/**
 * The pause switch. A host passes its env var as it stands, so any non-empty text pauses, `"0"` and `"false"` included:
 * a stop switch that a typo turns off is worse than one that stays on. Clearing the pause removes the var.
 */
export function isPaused(paused: boolean | string | undefined): boolean {
  return paused === true || (typeof paused === 'string' && paused !== '');
}
