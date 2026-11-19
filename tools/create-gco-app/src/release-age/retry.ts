/**
 * Wait out pnpm's release-age race, then retry the install (gco-devkit#1372).
 *
 * pnpm's `minimumReleaseAge` picks the newest parent version past the gate even when that parent's exact-pinned
 * dependencies are still inside it, and never falls back to an older parent. Between the two crossings a fresh
 * resolution fails with `ERR_PNPM_NO_MATURE_MATCHING_VERSION`. That gap is minutes long, so this waits for the
 * version pnpm named to pass the gate, then resolves again.
 *
 * The gate is never weakened: no `minimumReleaseAgeExclude`, no override, no lower age. Only this exact error, a
 * message naming one package@version, a successful registry lookup and a wait inside the limit lead to a retry.
 * Anything else returns the failed attempt as it is, its output intact.
 *
 * Retried more than once because a parent's exact children clear one after another: on 2026-11-17 `@sentry/core`
 * 11.12.0 passed the gate at 16:07:00Z and its sibling `@sentry/server-utils` 11.12.0 at 16:09:07Z, so a retry
 * timed for the first failed on the second. A retry only follows a failure naming a version not yet waited for.
 *
 * Every side effect is injected, and nothing here imports from create-gco-app, so the module moves as-is.
 */

/** The longest total time spent waiting across every retry of one install. */
export const RELEASE_AGE_WAIT_LIMIT_MS = 15 * 60_000;

/** The most installs one call runs, the first included. */
export const MAX_INSTALL_ATTEMPTS = 4;

/**
 * Added to each wait. pnpm judges maturity against this machine's clock, so a wait timed to the millisecond would
 * fail on a clock running a few seconds behind the registry's.
 */
export const RELEASE_AGE_SETTLE_MS = 5_000;

export interface InstallResult {
  readonly exitCode: number | null;
  /** The attempt's combined output, which is where pnpm prints the error. */
  readonly output: string;
}

export interface ImmatureVersion {
  readonly name: string;
  readonly version: string;
}

export interface ReleaseAgeDeps {
  /** The `minimumReleaseAge` in force where the install runs, in minutes. Rejects when it cannot be read. */
  gateMinutes(): Promise<number>;
  /** When the registry pnpm uses published `name@version`. Rejects when the lookup fails. */
  publishedAt(name: string, version: string): Promise<Date>;
  now(): Date;
  sleep(ms: number): Promise<void>;
  log(line: string): void;
}

const ERROR_CODE = /\bERR_PNPM_[A-Z0-9_]+\b/g;
const IMMATURE =
  /\[ERR_PNPM_NO_MATURE_MATCHING_VERSION\] Version (\S+) \(released [^)]*\) of (\S+) does not meet the minimumReleaseAge constraint/g;

/**
 * The one package@version pnpm 11.1.2 names as too young, or `undefined` when the output carries any other pnpm
 * error code, a form that names no single version, or two different versions.
 */
export function parseImmatureVersion(output: string): ImmatureVersion | undefined {
  const codes = new Set(output.match(ERROR_CODE) ?? []);
  if (codes.size !== 1 || !codes.has('ERR_PNPM_NO_MATURE_MATCHING_VERSION')) return undefined;
  const named = [...output.matchAll(IMMATURE)].map(([, version = '', name = '']) => ({ name, version }));
  const [first] = named;
  if (first === undefined || named.some((n) => n.name !== first.name || n.version !== first.version)) {
    return undefined;
  }
  return first;
}

/** How long until a version published at `publishedAt` passes a gate of `gateMinutes`, plus the settle margin. */
export function releaseAgeWaitMs(input: { publishedAt: Date; gateMinutes: number; now: Date }): number {
  const passesAt = input.publishedAt.getTime() + input.gateMinutes * 60_000;
  return Math.max(0, passesAt - input.now.getTime()) + RELEASE_AGE_SETTLE_MS;
}

/** How long to wait before the next attempt, or `undefined` when the failure is not one to wait out. */
async function plannedWait(
  result: InstallResult,
  waitedFor: Set<string>,
  waitedMs: number,
  deps: ReleaseAgeDeps,
): Promise<{ target: string; ms: number } | undefined> {
  const immature = parseImmatureVersion(result.output);
  if (immature === undefined) return undefined;
  const target = `${immature.name}@${immature.version}`;
  if (waitedFor.has(target)) return undefined;
  let ms: number;
  try {
    const [gateMinutes, publishedAt] = await Promise.all([
      deps.gateMinutes(),
      deps.publishedAt(immature.name, immature.version),
    ]);
    ms = releaseAgeWaitMs({ publishedAt, gateMinutes, now: deps.now() });
  } catch {
    return undefined;
  }
  if (!Number.isFinite(ms) || waitedMs + ms > RELEASE_AGE_WAIT_LIMIT_MS) return undefined;
  return { target, ms };
}

/**
 * Run `install`; while it fails on a version still inside the release-age gate that passes it within the limit, wait
 * and run it again. Returns the last attempt's result: the caller fails on it exactly as it would have without this.
 */
export async function installWithReleaseAgeRetry(
  install: () => Promise<InstallResult>,
  deps: ReleaseAgeDeps,
): Promise<InstallResult> {
  const waitedFor = new Set<string>();
  let waitedMs = 0;
  let result = await install();
  for (let attempt = 2; attempt <= MAX_INSTALL_ATTEMPTS && result.exitCode !== 0; attempt += 1) {
    const wait = await plannedWait(result, waitedFor, waitedMs, deps);
    if (wait === undefined) break;
    deps.log(
      `waiting ${String(Math.ceil(wait.ms / 1000))} s for ${wait.target} to pass the release-age gate, ` +
        `then retrying the install (attempt ${String(attempt)} of ${String(MAX_INSTALL_ATTEMPTS)})`,
    );
    waitedFor.add(wait.target);
    waitedMs += wait.ms;
    await deps.sleep(wait.ms);
    result = await install();
  }
  return result;
}
