// Pi's failures as the package's error kinds. pi-ai reports a failed request as one string: the HTTP
// status, when there was one, is its prefix, under one of two separators (`"401 {…}"`, `"400: {…}"`), and no header
// reaches it, so no Pi error carries a reset time or a retry delay.
import { AgentError, type ErrorKind } from '@galanov-and-co/agent/harness';

/** A body that says the content was refused, under any status: fal's checker, OpenRouter's moderation, a filter stop. */
const REFUSED = /content_policy_violation|"flagged_input"|finish_reason: content_filter/;

/**
 * A request that got no answer, or whose stream was cut. A cut mid-answer gives one of two strings (measured
 * against fal over TLS): `terminated`, the platform `fetch`'s error for a body whose connection closed, through an
 * HTTP/1.1 tunnel, and `Stream ended without finish_reason`, Pi's own, on a direct HTTP/2 connection.
 */
const NETWORK =
  /^Connection error\.|fetch failed|\bE(?:CONNREFUSED|CONNRESET|TIMEDOUT|PIPE|AI_AGAIN|NOTFOUND)\b|^Request timed out\.|finish_reason: network_error|^Stream ended without finish_reason|^terminated(?:$|:)/;

/** fal's refusal of a good key on an account with no balance left, as `User is locked. Reason: TOP_UP`. */
const NEEDS_TOP_UP = /\buser is locked\b.*\btop[ _-]?up\b/is;

function kindOfStatus(status: number): ErrorKind {
  if (status === 401 || status === 403) return 'auth';
  // An API key's limit: the breaker is for subscriptions.
  if (status === 429) return 'limit';
  if (status === 400) return 'invalid';
  if (status >= 500 && status <= 599) return 'transient';
  return 'unknown';
}

function kindOf(detail: string): ErrorKind {
  if (REFUSED.test(detail)) return 'refusal';
  const status = /^(\d{3})(?=$|[: ])/.exec(detail)?.[1];
  if (status !== undefined) return kindOfStatus(Number(status));
  return NETWORK.test(detail) ? 'transient' : 'unknown';
}

/** The error for the string Pi gave a failed request. */
export function classifyError(detail: string): AgentError {
  const kind = kindOf(detail);
  return new AgentError(
    kind,
    detail || 'Pi reported a failed request with no detail',
    kind === 'auth' && NEEDS_TOP_UP.test(detail) ? { reason: 'account_needs_top_up' } : {},
  );
}
