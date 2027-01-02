// fal's failures as the package's error kinds. A result read carrying fal's error body is a job's outcome
// whatever its HTTP status: `detail` is an array of `{ loc, msg, type }` for a model error and a string for a request
// error (https://fal.ai/docs/model-apis/errors). A failed job's body is seen only at its result read, as a 422
// (seen live). A request whose cancel took effect is answered 499 with `error_type`
// `client_cancelled` (fal's docs; seen live once, on 2026-10-12, with that body): the job ended `aborted`.
import { AgentError, type ErrorKind } from '../../errors.js';

/** The 422 types that are the model's or the provider's refusal of the content, not a fault of the request. */
const REFUSALS: readonly string[] = ['content_policy_violation', 'no_media_generated'];

/** fal's 403 for a good key on an account with no balance left: `User is locked. Reason: TOP_UP`, seen live. */
const NEEDS_TOP_UP = /\buser is locked\b.*\btop[ _-]?up\b/is;

/** fal's text is quoted up to this length: a message is a line, never a payload. */
const MESSAGE_CHARS = 300;

function kindOf(status: number, firstType: string | undefined): ErrorKind {
  if (status === 422)
    return firstType !== undefined && REFUSALS.includes(firstType) ? 'refusal' : 'invalid';
  if (status === 401 || status === 403) return 'auth';
  if (status === 429) return 'limit';
  if (status >= 400 && status < 500) return 'invalid';
  if (status >= 500 && status < 600) return 'transient';
  return 'unknown';
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const cut = (text: string): string =>
  text.length > MESSAGE_CHARS ? `${text.slice(0, MESSAGE_CHARS)}…` : text;

/**
 * The error a reply's body states, or `undefined` when the body is not fal's error body: a reply a proxy or a dead
 * route wrote, which says nothing of the job. The message carries the first entry's `type` and `msg`, never its
 * `input`, which echoes the request.
 */
export function falError(status: number, body: unknown): AgentError | undefined {
  if (!isRecord(body)) return undefined;
  const detail = body['detail'];
  if (typeof detail === 'string') {
    if (detail === '') return undefined;
    const cancelled = status === 499 || body['error_type'] === 'client_cancelled';
    const kind = cancelled ? 'aborted' : kindOf(status, undefined);
    return new AgentError(
      kind,
      `fal answered ${String(status)}: ${cut(detail)}`,
      kind === 'auth' && NEEDS_TOP_UP.test(detail) ? { reason: 'account_needs_top_up' } : {},
    );
  }
  if (!Array.isArray(detail)) return undefined;
  const first: unknown = detail[0];
  if (!isRecord(first)) return undefined;
  const type = typeof first['type'] === 'string' ? first['type'] : undefined;
  const msg = typeof first['msg'] === 'string' ? first['msg'] : undefined;
  const named = [type, msg === undefined ? undefined : cut(msg)].filter(
    (part) => part !== undefined,
  );
  return new AgentError(
    kindOf(status, type),
    `fal answered ${String(status)}${named.length === 0 ? '' : ` ${named.join(': ')}`}`,
  );
}

/** The error of a submit's reply that carries no body of fal's: its status alone decides. */
export function falStatusError(status: number): AgentError {
  return new AgentError(
    kindOf(status, undefined),
    `fal answered ${String(status)} with no error body`,
  );
}
