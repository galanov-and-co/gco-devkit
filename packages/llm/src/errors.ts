import type { ClassifiedError } from './types.js';

/**
 * Classify a failed turn as `transient` (retry), `limit` (cool the account,
 * with `until` when the vendor names a reset time) or `fatal` (write `error`
 * at once) — the runtime RFC §20 contract, corrected to the three-way split
 * decisions.md D5/D6 and Phase 2 step 2.6 record (the RFC's own §20 prose
 * still reads `rate_limited(until?) | auth | other`).
 *
 * Stateless (RFC §20 principle): the result depends only on `e`, never on
 * anything classified before it, so classifying the same error twice always
 * returns the same kind. Phase 1 carries no vendor error shapes yet — those
 * are Phase 2's (`backends/claude.ts`, `backends/codex.ts`) — so every error
 * here falls back to `transient`: most opaque failures are a blip, and it is
 * the caller's own retry budget (up to two more attempts, RFC §20), not this
 * function, that bounds how long a genuinely bad but unrecognisable error
 * keeps retrying before the caller gives up.
 */
export function classifyError(e: unknown): ClassifiedError {
  return { kind: 'transient', cause: e };
}
