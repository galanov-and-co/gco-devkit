export const ACCEPTANCE_LIVE_STACK_TIMEOUT_ENV =
  'GCO_ACCEPTANCE_LIVE_STACK_TIMEOUT_MINUTES';

/**
 * How many acceptance lanes run at once on this host; `scripts/acceptance-lanes.ts`
 * sets it for both lanes it starts. Unset is one.
 */
export const ACCEPTANCE_CONCURRENT_LANES_ENV = 'GCO_ACCEPTANCE_CONCURRENT_LANES';

// A hang detector, not a performance gate. Uncontended, the setup took about
// 6.6 min (2026-10-04); with another suite loading the shared Docker Desktop
// VM it ran past 10 min twice (2026-10-05). The default is per lane, as
// headroom for lanes sharing one host.
const DEFAULT_LIVE_STACK_TIMEOUT_MINUTES = 20;
export const ACCEPTANCE_LIVE_STACK_HOOK_GRACE_MS = 5 * 60_000;
const MAX_TIMER_MS = 2_147_483_647;

/**
 * Resolve the live Compose setup timeout, which covers the image builds and
 * `up --wait`. The builds run `acceptanceLiveStackBuildConcurrency()` at a
 * time, one by default: slower, but within a shared Docker Desktop VM's memory.
 * The default is twenty minutes per concurrent lane
 * (`ACCEPTANCE_CONCURRENT_LANES_ENV`), as headroom for lanes sharing one host.
 * An explicit minute value wins.
 */
export function acceptanceLiveStackTimeoutMs(
  env: NodeJS.ProcessEnv = process.env,
): number {
  const raw = env[ACCEPTANCE_LIVE_STACK_TIMEOUT_ENV];
  if (raw === undefined) {
    return DEFAULT_LIVE_STACK_TIMEOUT_MINUTES * concurrentLanes(env) * 60_000;
  }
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

/** The number of lanes running at once: `ACCEPTANCE_CONCURRENT_LANES_ENV`, or one. */
function concurrentLanes(env: NodeJS.ProcessEnv): number {
  const raw = env[ACCEPTANCE_CONCURRENT_LANES_ENV];
  if (raw === undefined) return 1;
  if (!/^[1-9]\d?$/.test(raw)) {
    throw new Error(
      `${ACCEPTANCE_CONCURRENT_LANES_ENV} must be a whole number of lanes from 1 to 99; received ${JSON.stringify(raw)}.`,
    );
  }
  return Number(raw);
}

export const ACCEPTANCE_LIVE_STACK_BUILD_CONCURRENCY_ENV =
  'GCO_ACCEPTANCE_LIVE_STACK_BUILD_CONCURRENCY';

const DEFAULT_LIVE_STACK_BUILD_CONCURRENCY = 1;

/**
 * Resolve how many live-stack images `startLiveStack` builds at once. One by default, for a 4.8 GiB Docker Desktop
 * VM; devkit's fleet workflows set three, where one at a time ran the full-multi-stack setup into its deadline.
 */
export function acceptanceLiveStackBuildConcurrency(
  env: NodeJS.ProcessEnv = process.env,
): number {
  const raw = env[ACCEPTANCE_LIVE_STACK_BUILD_CONCURRENCY_ENV];
  if (raw === undefined) return DEFAULT_LIVE_STACK_BUILD_CONCURRENCY;
  if (!/^[1-9]\d*$/.test(raw)) {
    throw new Error(
      `${ACCEPTANCE_LIVE_STACK_BUILD_CONCURRENCY_ENV} must be a positive integer number of images; received ${JSON.stringify(raw)}.`,
    );
  }
  return Number(raw);
}
