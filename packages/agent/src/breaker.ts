// The process-wide skip list (RFC §10, D19): a spent subscription is skipped until it renews, for every agent in
// the process. Keyed by harness and access kind; an API key never trips it.
import type { AuthMethod } from './contracts.js';
import { LIMIT_COOLDOWN_MS } from './declarations/defaults.js';

const skipped = new Map<string, number>();

const key = (harness: string, access: AuthMethod): string => `${harness}:${access}`;

/**
 * Records a subscription limit: until its reset time, or for `LIMIT_COOLDOWN_MS` from now when the vendor gave none
 * or one that does not parse (D19, D29 S9). An API key never trips it.
 */
export function trip(harness: string, access: AuthMethod, resetsAt: string | undefined): void {
  if (access !== 'subscription') return;
  const reset = resetsAt === undefined ? Number.NaN : Date.parse(resetsAt);
  const until = Number.isNaN(reset) ? Date.now() + LIMIT_COOLDOWN_MS : reset;
  skipped.set(key(harness, access), Math.max(until, skipped.get(key(harness, access)) ?? 0));
}

/** The time a harness is skipped until, ISO 8601, or undefined once it has passed. */
export function skippedUntil(harness: string, access: AuthMethod): string | undefined {
  const until = skipped.get(key(harness, access));
  if (until === undefined) return undefined;
  if (Date.now() >= until) {
    skipped.delete(key(harness, access));
    return undefined;
  }
  return new Date(until).toISOString();
}

/** Test-only: empties the skip list. The package entry does not re-export it (D19). */
export function resetBreaker(): void {
  skipped.clear();
}
