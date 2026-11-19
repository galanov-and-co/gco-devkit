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

import { stripVTControlCharacters } from 'node:util';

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

/** The pnpm whose message form the parser reads: the one scaffolds pin. Later forms are not parsed, and fail as before. */
export const PARSED_PNPM_VERSION = '11.1.2';

const ERROR_CODE = /\bERR_PNPM_[A-Z0-9_]+\b/g;
const IMMATURE =
  /\[ERR_PNPM_NO_MATURE_MATCHING_VERSION\] Version (\S+) \(released [^)]*\) of (\S+) does not meet the minimumReleaseAge constraint/g;

/**
 * The one package@version pnpm {@link PARSED_PNPM_VERSION} names as too young, or `undefined` when the output carries any other pnpm
 * error code, a form that names no single version, or two different versions.
 */
export function parseImmatureVersion(raw: string): ImmatureVersion | undefined {
  // With colour forced (`FORCE_COLOR`, `color=always`) pnpm puts escape codes inside the brackets.
  const output = stripVTControlCharacters(raw);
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

/** What one install call has waited for so far. */
interface Waited {
  readonly targets: Set<string>;
  ms: number;
}

type Plan = { wait: true; target: string; ms: number } | { wait: false; reason?: string };

/**
 * Whether to wait before the next attempt, and for how long. A declined wait on this error says why, so a red that
 * follows shows the retry was considered; any other failure declines silently, as it is none of this module's business.
 */
async function plan(result: InstallResult, waited: Waited, deps: ReleaseAgeDeps): Promise<Plan> {
  const { targets: waitedFor, ms: waitedMs } = waited;
  const immature = parseImmatureVersion(result.output);
  if (immature === undefined) return { wait: false };
  const target = `${immature.name}@${immature.version}`;
  if (waitedFor.has(target)) return { wait: false, reason: `not waiting for ${target} again: it was already waited for` };
  let ms: number;
  try {
    const [gateMinutes, publishedAt] = await Promise.all([
      deps.gateMinutes(),
      deps.publishedAt(immature.name, immature.version),
    ]);
    ms = releaseAgeWaitMs({ publishedAt, gateMinutes, now: deps.now() });
  } catch (error) {
    return { wait: false, reason: `not waiting for ${target}: ${error instanceof Error ? error.message : String(error)}` };
  }
  if (!Number.isFinite(ms) || waitedMs + ms > RELEASE_AGE_WAIT_LIMIT_MS) {
    const already = waitedMs > 0 ? ` after ${seconds(waitedMs)} s of waiting` : '';
    return {
      wait: false,
      reason:
        `not waiting for ${target}: it passes the release-age gate in ${seconds(ms)} s, ` +
        `past the ${seconds(RELEASE_AGE_WAIT_LIMIT_MS)} s limit${already}`,
    };
  }
  return { wait: true, target, ms };
}

function seconds(ms: number): string {
  return String(Math.ceil(ms / 1000));
}

/**
 * Run `install`; while it fails on a version still inside the release-age gate that passes it within the limit, wait
 * and run it again. Returns the last attempt's result: the caller fails on it exactly as it would have without this.
 */
export async function installWithReleaseAgeRetry(
  install: () => Promise<InstallResult>,
  deps: ReleaseAgeDeps,
): Promise<InstallResult> {
  const waited: Waited = { targets: new Set<string>(), ms: 0 };
  let result = await install();
  for (let attempt = 2; result.exitCode !== 0; attempt += 1) {
    const next = await plan(result, waited, deps);
    if (!next.wait) {
      if (next.reason !== undefined) deps.log(next.reason);
      break;
    }
    if (attempt > MAX_INSTALL_ATTEMPTS) {
      deps.log(`not waiting for ${next.target}: the install already ran ${String(MAX_INSTALL_ATTEMPTS)} times`);
      break;
    }
    deps.log(
      `waiting ${seconds(next.ms)} s for ${next.target} to pass the release-age gate, ` +
        `then retrying the install (attempt ${String(attempt)} of ${String(MAX_INSTALL_ATTEMPTS)})`,
    );
    waited.targets.add(next.target);
    waited.ms += next.ms;
    await deps.sleep(next.ms);
    result = await install();
  }
  return result;
}
