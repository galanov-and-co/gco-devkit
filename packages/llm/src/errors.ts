import type { ClassifiedError } from './types.js';

/**
 * The wire shape `backends/claude.ts` builds from an SDK message it cannot
 * complete a turn from: the granular vendor code when the turn saw one
 * (`SDKAssistantMessageError`, e.g. `'rate_limit'`, `'overloaded'`,
 * `'authentication_failed'`), else the terminal result's coarse `subtype`
 * (e.g. `'error_during_execution'`), verified against
 * `@anthropic-ai/claude-agent-sdk@0.3.272`'s `sdk.d.ts`.
 */
export interface ClaudeVendorError {
  provider: 'claude';
  code: string;
  /** Milliseconds until the vendor says the account cools, when known. The Agent SDK's message stream carries no structured retry-after today (`SDKAssistantMessageError` is a bare string enum) — see phase-2-llm-backends.md Issues Encountered — so this is populated only when a caller's own `vendorOptions` handling supplies it. */
  retryAfterMs?: number;
  cause: unknown;
}

/**
 * The wire shape `backends/codex.ts` builds from a turn's `TurnError`:
 * `codexErrorInfo`'s tag (`CodexErrorInfo`, e.g. `'rateLimitExceeded'`,
 * `'unauthorized'`), verified against the app-server protocol generated from
 * codex-cli 0.153.4 (`codex app-server generate-ts --experimental`).
 */
export interface CodexVendorError {
  provider: 'codex';
  /**
   * `CodexErrorInfo`'s tag, when a bare string (`'rateLimitExceeded'`,
   * `'unauthorized'`, ...); an object-shaped variant carrying an upstream
   * HTTP status (`{ httpConnectionFailed: { httpStatusCode } }` and similar);
   * or `null` when the turn carried no structured info at all.
   */
  info: string | Record<string, unknown> | null;
  cause: unknown;
}

/** A raw Node system error or an HTTP-status-bearing error object, the shape a transport failure (ECONNRESET, a 5xx) arrives in when no vendor wrapped it first. */
interface SystemLikeError {
  code?: string;
  status?: number;
  cause?: unknown;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isClaudeVendorError(value: unknown): value is ClaudeVendorError {
  return isRecord(value) && value['provider'] === 'claude' && typeof value['code'] === 'string';
}

function isCodexVendorError(value: unknown): value is CodexVendorError {
  return isRecord(value) && value['provider'] === 'codex' && 'info' in value;
}

const CLAUDE_LIMIT_CODES = new Set(['rate_limit', 'overloaded']);
const CLAUDE_FATAL_CODES = new Set([
  'authentication_failed',
  'oauth_org_not_allowed',
  'invalid_request',
]);

function classifyClaude(error: ClaudeVendorError): ClassifiedError {
  const until =
    error.retryAfterMs !== undefined ? new Date(Date.now() + error.retryAfterMs) : undefined;
  if (CLAUDE_LIMIT_CODES.has(error.code)) {
    return { kind: 'limit', until, cause: error.cause };
  }
  if (CLAUDE_FATAL_CODES.has(error.code)) {
    return { kind: 'fatal', cause: error.cause };
  }
  // Every other code (server_error, unknown, account_on_hold,
  // verification_required, billing_error, model_not_found, max_output_tokens,
  // cloud_credential_error, a coarse result subtype, ...) falls to the
  // stateless default: transient, bounded by the caller's own retry budget
  // (RFC §20), never this function's.
  return { kind: 'transient', cause: error.cause };
}

const CODEX_LIMIT_INFO = new Set(['rateLimitExceeded', 'usageLimitExceeded']);
const CODEX_FATAL_INFO = new Set(['unauthorized', 'badRequest']);

/**
 * The object-shaped `CodexErrorInfo` variants (`httpConnectionFailed`,
 * `responseStreamConnectionFailed`, `responseStreamDisconnected`,
 * `responseTooManyFailedAttempts`) all wrap a single key carrying
 * `{ httpStatusCode: number | null }` — read it out generically rather than
 * naming each variant, since the status is what decides the classification,
 * not which variant carried it.
 */
function httpStatusOf(info: Record<string, unknown>): number | undefined {
  const variant = Object.values(info)[0];
  if (variant && typeof variant === 'object' && 'httpStatusCode' in variant) {
    return typeof variant.httpStatusCode === 'number' ? variant.httpStatusCode : undefined;
  }
  return undefined;
}

function classifyCodex(error: CodexVendorError): ClassifiedError {
  // A failed local spawn is wrapped in a JSON-RPC close reason before it gets
  // here. Preserve its system code so the caller does not retry a missing CLI.
  if (
    isRecord(error.cause) &&
    isRecord(error.cause['data']) &&
    error.cause['data']['systemCode'] === 'ENOENT'
  ) {
    return { kind: 'fatal', cause: error.cause };
  }
  if (typeof error.info === 'string') {
    if (CODEX_LIMIT_INFO.has(error.info)) return { kind: 'limit', cause: error.cause };
    if (CODEX_FATAL_INFO.has(error.info)) return { kind: 'fatal', cause: error.cause };
  } else if (error.info !== null) {
    // An object-shaped variant carrying an upstream HTTP status — a 401
    // means the same thing the bare `unauthorized` tag does.
    if (httpStatusOf(error.info) === 401) return { kind: 'fatal', cause: error.cause };
  }
  // serverOverloaded, internalServerError, a non-401 httpConnectionFailed /
  // responseStreamConnectionFailed / responseStreamDisconnected /
  // responseTooManyFailedAttempts, contextWindowExceeded,
  // sessionBudgetExceeded, cyberPolicy, misalignmentPolicyViolation,
  // threadRollbackFailed, sandboxError, activeTurnNotSteerable, 'other', and
  // null (no structured info) all fall to the stateless default: transient.
  return { kind: 'transient', cause: error.cause };
}

function classifySystemLike(error: SystemLikeError, cause: unknown): ClassifiedError {
  // A missing local harness cannot recover by retrying the same process launch.
  if (error.code === 'ENOENT') return { kind: 'fatal', cause };
  if (error.status === 429) return { kind: 'limit', cause };
  if (error.status === 401 || error.status === 403) return { kind: 'fatal', cause };
  // A 5xx, ECONNRESET, or anything else this shape can carry (a status this
  // function does not special-case, or a code other than ECONNRESET) is all
  // the same outcome: transient, bounded by the caller's own retry budget
  // (RFC §20) rather than by naming every code that lands here.
  return { kind: 'transient', cause };
}

/**
 * Classify a failed turn as `transient` (retry), `limit` (cool the account,
 * with `until` when the vendor names a reset time) or `fatal` (write `error`
 * at once) — the runtime RFC §20 contract, corrected to the three-way split
 * decisions.md D5/D6 and phase-2-llm-backends.md record (the RFC's own §20
 * prose still reads `rate_limited(until?) | auth | other`).
 *
 * Stateless (RFC §20 principle): the result depends only on `e`, never on
 * anything classified before it. Recognises the two vendor wire shapes the
 * backends build (`ClaudeVendorError`, `CodexVendorError`) plus a raw
 * Node/HTTP-shaped error (`{ code }` / `{ status }`, e.g. `ECONNRESET` or a
 * 5xx surfaced before a backend could wrap it); every other shape —
 * including a bare `Error`, a string, `null`, or an object this function
 * does not recognise — falls back to `transient`: most opaque failures are a
 * blip, and it is the caller's own retry budget (up to two more attempts,
 * RFC §20), not this function, that bounds how long a genuinely bad but
 * unrecognisable error keeps retrying before the caller gives up.
 */
export function classifyError(e: unknown): ClassifiedError {
  if (isClaudeVendorError(e)) {
    return classifyClaude(e);
  }
  if (isCodexVendorError(e)) {
    return classifyCodex(e);
  }
  if (isRecord(e) && (typeof e['code'] === 'string' || typeof e['status'] === 'number')) {
    return classifySystemLike(e, e);
  }
  return { kind: 'transient', cause: e };
}
