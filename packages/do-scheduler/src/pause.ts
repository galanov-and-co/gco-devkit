/**
 * The pause switch. A host passes its env var as it stands, so every value but `undefined`, `null`, `false` and `''`
 * pauses, `"0"`, `"false"` and the number 0 included: a stop switch that a typo turns off is worse than one that stays
 * on. Clearing the pause removes the var.
 */
export function isPaused(paused: unknown): boolean {
  return paused !== undefined && paused !== null && paused !== false && paused !== '';
}
