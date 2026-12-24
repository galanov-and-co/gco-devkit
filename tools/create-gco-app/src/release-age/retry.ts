/**
 * Wait out pnpm's release-age race, then retry the install (gco-devkit#1372).
 *
 * pnpm's `minimumReleaseAge` picks the newest parent version past the gate even when that parent's exact-pinned
 * dependencies are still inside it, and never falls back to an older parent. Between the two crossings a fresh
 * resolution fails with `ERR_PNPM_NO_MATURE_MATCHING_VERSION`. That gap is minutes long, so this waits for the
 * versions pnpm named to pass the gate, then resolves again.
 *
 * The gate is never weakened: no `minimumReleaseAgeExclude`, no override, no lower age. Only this exact error, a
 * message naming every version it counts with its publish time, and a wait inside the limit lead to a retry.
 * Anything else returns the failed attempt as it is, its output intact.
 *
 * pnpm names every version of the resolution that is too young, so one wait covers a parent's exact children, which
 * clear one after another. Retried more than once because the retry resolves afresh, and can pick a parent that
 * passed the gate during the wait. A retry only follows a failure naming no version already waited for.
 *
 * Every side effect is injected, and nothing here imports from create-gco-app, so the module moves as-is.
 */

import { stripVTControlCharacters } from 'node:util';

/** The longest total time spent waiting across every retry of one install. */
export const RELEASE_AGE_WAIT_LIMIT_MS = 10 * 60_000;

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
  readonly publishedAt: Date;
}

export interface ReleaseAgeDeps {
  /** The `minimumReleaseAge` in force where the install runs, in minutes. Rejects when it cannot be read. */
  gateMinutes(): Promise<number>;
  now(): Date;
  sleep(ms: number): Promise<void>;
  log(line: string): void;
}

/** The pnpm whose message form the parser reads: the one scaffolds pin. Later forms are not parsed, and fail as before. */
export const PARSED_PNPM_VERSION = '12.27.0';

const ERROR_CODE = /\bERR_PNPM_[A-Z0-9_]+\b/g;
const COUNT = /(\d+) versions? (?:does|do) not meet the minimumReleaseAge constraint:/g;
// `\s+`: pnpm wraps its error text to the terminal's width.
const IMMATURE = /(\S+)@(\S+)\s+was\s+published\s+at\s+(\S+),\s+within\s+the\s+minimumReleaseAge\s+cutoff/g;

/**
 * Every package@version pnpm {@link PARSED_PNPM_VERSION} names as too young, or `undefined` when the output carries any
 * other pnpm error code, or does not name with a publish time each version it counts.
 */
export function parseImmatureVersions(raw: string): ImmatureVersion[] | undefined {
  // With colour forced (`FORCE_COLOR`, `color=always`) pnpm puts escape codes around the code and each line's start.
  const output = stripVTControlCharacters(raw);
  const codes = new Set(output.match(ERROR_CODE) ?? []);
  if (codes.size !== 1 || !codes.has('ERR_PNPM_NO_MATURE_MATCHING_VERSION')) return undefined;
  const counts = [...output.matchAll(COUNT)].map(([, count]) => Number(count));
  const named = [...output.matchAll(IMMATURE)].map(([, name = '', version = '', at = '']) => ({
    name,
    version,
    publishedAt: new Date(at),
  }));
  if (counts.length !== 1 || counts[0] !== named.length || named.length === 0) return undefined;
  return named.some((n) => Number.isNaN(n.publishedAt.getTime())) ? undefined : named;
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

type Plan = { wait: true; targets: string[]; ms: number } | { wait: false; reason?: string };

/**
 * Whether to wait before the next attempt, and for how long. A declined wait on this error says why, so a red that
 * follows shows the retry was considered; any other failure declines silently, as it is none of this module's business.
 */
async function plan(result: InstallResult, waited: Waited, deps: ReleaseAgeDeps): Promise<Plan> {
  const { targets: waitedFor, ms: waitedMs } = waited;
  const immature = parseImmatureVersions(result.output);
  if (immature === undefined) return { wait: false };
  const targets = immature.map((v) => `${v.name}@${v.version}`);
  const target = targets.join(', ');
  const again = targets.filter((t) => waitedFor.has(t)).join(', ');
  if (again !== '') return { wait: false, reason: `not waiting for ${again} again: it was already waited for` };
  let ms: number;
  try {
    const gateMinutes = await deps.gateMinutes();
    const publishedAt = new Date(Math.max(...immature.map((v) => v.publishedAt.getTime())));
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
  return { wait: true, targets, ms };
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
    const target = next.targets.join(', ');
    if (attempt > MAX_INSTALL_ATTEMPTS) {
      deps.log(`not waiting for ${target}: the install already ran ${String(MAX_INSTALL_ATTEMPTS)} times`);
      break;
    }
    deps.log(
      `waiting ${seconds(next.ms)} s for ${target} to pass the release-age gate, ` +
        `then retrying the install (attempt ${String(attempt)} of ${String(MAX_INSTALL_ATTEMPTS)})`,
    );
    for (const t of next.targets) waited.targets.add(t);
    waited.ms += next.ms;
    await deps.sleep(next.ms);
    result = await install();
  }
  return result;
}
