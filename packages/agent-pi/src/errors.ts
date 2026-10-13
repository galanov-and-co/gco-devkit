// Pi's failures as the package's error kinds (W2, D6). pi-ai reports a failed request as one string: the HTTP
// status, when there was one, is its prefix, under one of two separators (`"401 {…}"`, `"400: {…}"`), and no header
// reaches it, so no Pi error carries a reset time or a retry delay.
import { AgentError, type ErrorKind } from '@galanov-and-co/agent/harness';

/** A body that says the content was refused, under any status: fal's checker, OpenRouter's moderation, a filter stop. */
const REFUSED = /content_policy_violation|"flagged_input"|finish_reason: content_filter/;

/**
 * A request that got no answer, or whose stream was cut. A cut mid-answer gives one of two strings (G1, measured
 * against fal over TLS): `terminated`, the platform `fetch`'s error for a body whose connection closed, through an
 * HTTP/1.1 tunnel, and `Stream ended without finish_reason`, Pi's own, on a direct HTTP/2 connection.
 */
const NETWORK =
  /^Connection error\.|fetch failed|\bE(?:CONNREFUSED|CONNRESET|TIMEDOUT|PIPE|AI_AGAIN|NOTFOUND)\b|^Request timed out\.|finish_reason: network_error|^Stream ended without finish_reason|^terminated(?:$|:)/;

function kindOfStatus(status: number): ErrorKind {
  if (status === 401 || status === 403) return 'auth';
  // An API key's limit: the breaker is for subscriptions (RFC §10).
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
  return new AgentError(kindOf(detail), detail || 'Pi reported a failed request with no detail');
}
