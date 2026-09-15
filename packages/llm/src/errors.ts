import type { ClassifiedError } from './types.js';

/**
 * Errors already classified once and not recognised as a vendor shape.
 * Phase 1 ships no vendor shapes yet (Phase 2 fills `claude.ts`/`codex.ts`
 * errors in), so every error classifies through the fallback below; this
 * set is what makes that fallback `transient` once, then `fatal` for the
 * *same* error object, instead of retrying an unrecognisable error forever.
 * Only object errors can be tracked by identity — see the comment below.
 */
const seenUnknown = new WeakSet<object>();

/**
 * Classify a failed turn as `transient` (retry), `limit` (cool the account,
 * with `until` when the vendor names a reset time) or `fatal` (write `error`
 * at once) — the runtime RFC §20 contract, corrected to the three-way split
 * decisions.md D5/D6 and Phase 2 step 2.6 record (the RFC's own §20 prose
 * still reads `rate_limited(until?) | auth | other`).
 *
 * Phase 1 carries no vendor error shapes — those are Phase 2's
 * (`backends/claude.ts`, `backends/codex.ts`) — so every error here falls
 * back: unrecognised is assumed `transient` once (most opaque failures are a
 * blip), and `fatal` if the exact same error is classified again, so a
 * genuinely bad unknown error cannot retry forever. An error that is not an
 * object (a string, a number thrown by hand) cannot be tracked by identity;
 * it always classifies `transient`, since there is no set membership to
 * escalate from — Phase 2 narrows this once real shapes exist to match
 * against first.
 */
export function classifyError(e: unknown): ClassifiedError {
  if (typeof e === 'object' && e !== null) {
    if (seenUnknown.has(e)) {
      return { kind: 'fatal', cause: e };
    }
    seenUnknown.add(e);
  }
  return { kind: 'transient', cause: e };
}
