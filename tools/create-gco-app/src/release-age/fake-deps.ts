/** A test stand-in for {@link ReleaseAgeDeps}: a clock its sleep advances, and a 7-day gate. */

import type { ReleaseAgeDeps } from './retry.js';

/** pnpm 12.27.0's failure on one version still inside the gate, with the cutoff of the fake clock's start. */
export const TOO_YOUNG = [
  'Progress: resolved 1, reused 0, downloaded 0, added 0',
  'Error: ERR_PNPM_NO_MATURE_MATCHING_VERSION',
  '',
  '  × installing dependencies',
  '  ╰─▶ 1 version does not meet the minimumReleaseAge constraint:',
  '        @sentry/core@11.12.0 was published at 2026-11-10T16:07:00.457Z, within the minimumReleaseAge cutoff (2026-11-10T16:06:52.000Z)',
  '  help: Run the install interactively to approve these picks, add them to minimumReleaseAgeExclude in pnpm-workspace.yaml, or wait for the packages to mature (move referenceTime forward if it is set).',
].join('\n');

/** `@sentry/core` 11.12.0 is 8 s short of a 7-day gate when the fake clock starts. */
export function fakeReleaseAge(): { deps: ReleaseAgeDeps; sleeps: number[]; logs: string[] } {
  let now = new Date('2026-11-17T16:06:52Z').getTime();
  const sleeps: number[] = [];
  const logs: string[] = [];
  const deps: ReleaseAgeDeps = {
    gateMinutes: () => Promise.resolve(10_080),
    now: () => new Date(now),
    sleep: (ms) => {
      sleeps.push(ms);
      now += ms;
      return Promise.resolve();
    },
    log: (line) => {
      logs.push(line);
    },
  };
  return { deps, sleeps, logs };
}

/** The gate {@link pnpmLookupsFarGate} answers: 100 years, so the wait {@link TOO_YOUNG} needs is past the limit. */
const FAR_GATE_MINUTES = 100 * 365 * 24 * 60;

/**
 * An `execFile` stand-in for the real lookup of the gate, answering one so long that code on its defaults declines at
 * once and never really waits.
 */
export function pnpmLookupsFarGate(...args: unknown[]): void {
  (args.at(-1) as (error: null, result: { stdout: string; stderr: string }) => void)(null, {
    stdout: `${String(FAR_GATE_MINUTES)}\n`,
    stderr: '',
  });
}

/** The command {@link pnpmLookupsFarGate} answers. */
export const PNPM_LOOKUPS = [['config', 'get', 'minimumReleaseAge']];

/** What a default that declines over {@link pnpmLookupsFarGate}'s gate logs. */
export const DECLINED_PAST_LIMIT =
  /^not waiting for @sentry\/core@11\.12\.0: it passes the release-age gate in \d+ s/;
