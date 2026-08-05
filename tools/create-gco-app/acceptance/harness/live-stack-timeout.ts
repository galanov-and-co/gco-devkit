export const ACCEPTANCE_LIVE_STACK_TIMEOUT_ENV =
  'GCO_ACCEPTANCE_LIVE_STACK_TIMEOUT_MINUTES';

const DEFAULT_LIVE_STACK_TIMEOUT_MINUTES = 10;
export const ACCEPTANCE_LIVE_STACK_HOOK_GRACE_MS = 5 * 60_000;
const MAX_TIMER_MS = 2_147_483_647;

/**
 * Resolve the live Compose setup timeout. Resource-constrained developer
 * machines may serialize image builds, which is slower but avoids Docker
 * Desktop exhausting memory.
 */
export function acceptanceLiveStackTimeoutMs(
  env: NodeJS.ProcessEnv = process.env,
): number {
  const raw = env[ACCEPTANCE_LIVE_STACK_TIMEOUT_ENV];
  if (raw === undefined) return DEFAULT_LIVE_STACK_TIMEOUT_MINUTES * 60_000;
  if (!/^[1-9]\d*$/.test(raw)) {
    throw new Error(
      `${ACCEPTANCE_LIVE_STACK_TIMEOUT_ENV} must be a positive integer number of minutes; received ${JSON.stringify(raw)}.`,
    );
  }
  const milliseconds = Number(raw) * 60_000;
  if (
    !Number.isSafeInteger(milliseconds) ||
    milliseconds + ACCEPTANCE_LIVE_STACK_HOOK_GRACE_MS > MAX_TIMER_MS
  ) {
    throw new Error(
      `${ACCEPTANCE_LIVE_STACK_TIMEOUT_ENV} exceeds the Node/Vitest timer limit after the setup grace period; received ${JSON.stringify(raw)}.`,
    );
  }
  return milliseconds;
}
