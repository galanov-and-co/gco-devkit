/**
 * Acceptance-only override for the throwaway scaffold's dependency-maturity
 * gate. The shipped template remains at its seven-day policy.
 */
export const ACCEPTANCE_MINIMUM_RELEASE_AGE_ENV = 'GCO_ACCEPTANCE_MINIMUM_RELEASE_AGE';

/**
 * Read the temporary acceptance maturity age in minutes. The default stays 0
 * so ordinary build- and run-tier runs keep their existing behavior; callers opt into a
 * nonzero floor only to avoid a known-bad just-published registry release.
 */
export function acceptanceMinimumReleaseAge(
  env: NodeJS.ProcessEnv = process.env,
): number {
  const raw = env[ACCEPTANCE_MINIMUM_RELEASE_AGE_ENV];
  if (raw === undefined) return 0;
  if (!/^\d+$/.test(raw)) {
    throw new Error(
      `${ACCEPTANCE_MINIMUM_RELEASE_AGE_ENV} must be a non-negative integer number of minutes; received ${JSON.stringify(raw)}.`,
    );
  }
  const value = Number(raw);
  if (!Number.isSafeInteger(value)) {
    throw new Error(
      `${ACCEPTANCE_MINIMUM_RELEASE_AGE_ENV} must be a safe integer number of minutes; received ${JSON.stringify(raw)}.`,
    );
  }
  return value;
}
