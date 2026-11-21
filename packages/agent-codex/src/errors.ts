// Codex's error kinds (D6, D15's Codex table, D19). A turn ends in error at `turn/completed` with `status: 'failed'`,
// its kind from `turn.error.codexErrorInfo`; on `usageLimitExceeded` the reset time comes from
// `account/rateLimits/read`. The generated protocol's errors carry no retry delay (`TurnError`, `ErrorNotification`,
// `CodexErrorInfo` on the pinned 0.169.0), so no Codex error sets `retryAfterMs`.
import { AgentError, type ErrorKind } from '@galanov-and-co/agent/harness';

import type { CodexErrorInfo } from './protocol/v2/CodexErrorInfo.js';
import type { GetAccountRateLimitsResponse } from './protocol/v2/GetAccountRateLimitsResponse.js';
import type { RateLimitSnapshot } from './protocol/v2/RateLimitSnapshot.js';
import type { TurnError } from './protocol/v2/TurnError.js';

const NAMED: Readonly<Record<string, ErrorKind>> = {
  unauthorized: 'auth',
  usageLimitExceeded: 'limit',
  rateLimitExceeded: 'limit',
  serverOverloaded: 'transient',
  internalServerError: 'transient',
  // New on 0.169.0: a capacity the provider lacks for now. `inferenceHookDenied` (a workspace hook blocked the
  // request) and `tooManyDenials` stay `unknown` until their class is measured (gco-devkit#1430).
  flexUnavailable: 'transient',
  policyCapacityUnavailable: 'transient',
  cyberPolicy: 'refusal',
  misalignmentPolicyViolation: 'refusal',
  badRequest: 'invalid',
  // New on 0.169.0: the model id is not served, which a retry never changes.
  modelNotFound: 'invalid',
};

/** The variants that carry the upstream HTTP status, each classed by it. */
const BY_STATUS = [
  'httpConnectionFailed',
  'responseStreamConnectionFailed',
  'responseStreamDisconnected',
  'responseTooManyFailedAttempts',
] as const;

function statusKind(status: number | null): ErrorKind {
  if (status === null) return 'transient';
  if (status === 401 || status === 403) return 'auth';
  if (status === 404 || status === 422) return 'invalid';
  if (status === 429) return 'limit';
  if (status >= 500 && status <= 599) return 'transient';
  return 'unknown';
}

/** D15's Codex table: the kind of a turn's `codexErrorInfo`; `other`, null and anything unlisted are `unknown`. */
export function errorInfoKind(info: CodexErrorInfo | null | undefined): ErrorKind {
  if (typeof info === 'string') return Object.hasOwn(NAMED, info) ? NAMED[info]! : 'unknown';
  if (typeof info !== 'object' || info === null) return 'unknown';
  for (const variant of BY_STATUS) {
    if (variant in info) {
      const status = (info as Record<string, { httpStatusCode?: number | null }>)[variant]
        ?.httpStatusCode;
      return statusKind(typeof status === 'number' ? status : null);
    }
  }
  return 'unknown';
}

/** Whether a failed turn's error is a spent subscription, whose reset time `account/rateLimits/read` gives (D19). */
export const isUsageLimit = (error: TurnError | null | undefined): boolean =>
  error?.codexErrorInfo === 'usageLimitExceeded';

/**
 * The latest `resetsAt` among the windows at or above 100% used: `rateLimits` and every `rateLimitsByLimitId` entry,
 * each with its `primary` and `secondary` window, as ISO 8601; none at 100% gives no reset time (D19).
 */
export function latestReset(
  limits: Partial<GetAccountRateLimitsResponse> | undefined,
): string | undefined {
  const snapshots: (RateLimitSnapshot | null | undefined)[] = [
    limits?.rateLimits,
    ...Object.values(limits?.rateLimitsByLimitId ?? {}),
  ];
  let latest: number | undefined;
  for (const snapshot of snapshots)
    for (const window of [snapshot?.primary, snapshot?.secondary]) {
      if (window == null || window.usedPercent < 100 || window.resetsAt == null) continue;
      if (latest === undefined || window.resetsAt > latest) latest = window.resetsAt;
    }
  return latest === undefined ? undefined : new Date(latest * 1000).toISOString();
}

/**
 * The vendor's message when a turn under `other` carries the upstream 400 `invalid_json_schema` body, as 0.157.1 and
 * the pinned 0.169.0 send an output schema the provider refuses (D29 Phase 4 execution; live L22, 2026-11-21).
 */
function schemaRefusal(error: TurnError | null | undefined): string | undefined {
  if (error?.codexErrorInfo !== 'other') return undefined;
  let body: unknown;
  try {
    body = JSON.parse(error.message);
  } catch {
    return undefined;
  }
  const upstream = body as {
    status?: unknown;
    error?: { code?: unknown; message?: unknown };
  } | null;
  if (upstream?.status !== 400 || upstream.error?.code !== 'invalid_json_schema') return undefined;
  return typeof upstream.error.message === 'string' ? upstream.error.message : error.message;
}

/** A failed turn's error, with the reset time when it is a spent subscription. */
export function turnError(error: TurnError | null | undefined, resetsAt?: string): AgentError {
  const refused = schemaRefusal(error);
  if (refused !== undefined) return new AgentError('invalid', refused);
  const kind = errorInfoKind(error?.codexErrorInfo);
  return new AgentError(
    kind,
    error?.message ?? 'the Codex turn failed',
    kind === 'limit' && resetsAt !== undefined ? { resetsAt } : {},
  );
}
