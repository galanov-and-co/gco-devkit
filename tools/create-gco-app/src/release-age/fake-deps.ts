/** A test stand-in for {@link ReleaseAgeDeps}: a clock its sleep advances, and one registry entry. */

import type { ReleaseAgeDeps } from './retry.js';

/** pnpm 11.1.2's failure on 2026-11-17, the scaffold path replaced. */
export const TOO_YOUNG = [
  '/scaffold/frontend/admin:',
  '[ERR_PNPM_NO_MATURE_MATCHING_VERSION] Version 11.12.0 (released 6 days ago) of @sentry/core does not meet the minimumReleaseAge constraint',
  '',
  'This error happened while installing the dependencies of lighthouse@13.6.0',
  ' at @sentry/node@11.12.0',
].join('\n');

/** `@sentry/core` 11.12.0 is 8 s short of a 7-day gate when the fake clock starts. */
export function fakeReleaseAge(): { deps: ReleaseAgeDeps; sleeps: number[]; logs: string[] } {
  let now = new Date('2026-11-17T16:06:52Z').getTime();
  const sleeps: number[] = [];
  const logs: string[] = [];
  const deps: ReleaseAgeDeps = {
    gateMinutes: () => Promise.resolve(10_080),
    publishedAt: () => Promise.resolve(new Date('2026-11-10T16:07:00.457Z')),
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

/**
 * An `execFile` stand-in for the real lookups: a 7-day gate, and `@sentry/core` 11.12.0 published just now. The
 * wait is then past the limit, so code on its default lookups declines at once and never really waits.
 */
export function pnpmLookupsPublishedNow(...args: unknown[]): void {
  const pnpmArgs = args[1] as string[];
  const stdout =
    pnpmArgs[0] === 'config' ? '10080\n' : JSON.stringify({ '11.12.0': new Date().toISOString() });
  (args.at(-1) as (error: null, result: { stdout: string; stderr: string }) => void)(null, {
    stdout,
    stderr: '',
  });
}

/** The two commands {@link pnpmLookupsPublishedNow} answers, in the order the retry asks them. */
export const PNPM_LOOKUPS = [
  ['config', 'get', 'minimumReleaseAge'],
  ['view', '@sentry/core@11.12.0', 'time', '--json'],
];

/** What a default that declines {@link pnpmLookupsPublishedNow}'s version logs. */
export const DECLINED_PAST_LIMIT =
  /^not waiting for @sentry\/core@11\.12\.0: it passes the release-age gate in \d+ s/;
