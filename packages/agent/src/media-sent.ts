// `sent: false`, shared by every media adapter. A failed submit carries it only where the package knows no
// submit request left: a request refused before it was made, an upload or a sign that failed, or a connection that
// failed with a cause on the closed list below, at any depth. A harness marks a turn's error the same way where it
// knows no model request of the turn left.
import { AgentError } from './errors.js';

/** Connection failures after which no request can have reached the provider: no address, or no connection. */
const NEVER_SENT = new Set(['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED']);

/** Whether `thrown`, its `cause` or an `AggregateError`'s `errors`, at any depth, is a failure on the closed list. */
export function neverSent(thrown: unknown): boolean {
  const seen = new Set<unknown>();
  const visit = (value: unknown): boolean => {
    if (typeof value !== 'object' || value === null || seen.has(value)) return false;
    seen.add(value);
    const { code, cause, errors } = value as { code?: unknown; cause?: unknown; errors?: unknown };
    if (typeof code === 'string' && NEVER_SENT.has(code)) return true;
    if (visit(cause)) return true;
    return Array.isArray(errors) && errors.some(visit);
  };
  return visit(thrown);
}

/** The same error, marked as one after which no request left. */
export function unsent(error: AgentError): AgentError {
  if (error.sent === false) return error;
  return new AgentError(error.kind, error.message, {
    ...(error.reason === undefined ? {} : { reason: error.reason }),
    ...(error.resetsAt === undefined ? {} : { resetsAt: error.resetsAt }),
    ...(error.retries === undefined ? {} : { retries: error.retries }),
    ...(error.retryAfterMs === undefined ? {} : { retryAfterMs: error.retryAfterMs }),
    attempts: error.attempts,
    skipped: error.skipped,
    ...(error.cause === undefined ? {} : { cause: error.cause }),
    sent: false,
  });
}
