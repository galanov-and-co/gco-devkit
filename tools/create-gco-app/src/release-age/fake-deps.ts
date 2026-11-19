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
