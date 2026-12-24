import { describe, expect, it } from 'vitest';

import {
  MAX_INSTALL_ATTEMPTS,
  PARSED_PNPM_VERSION,
  RELEASE_AGE_SETTLE_MS,
  RELEASE_AGE_WAIT_LIMIT_MS,
  installWithReleaseAgeRetry,
  parseImmatureVersions,
  releaseAgeWaitMs,
  type InstallResult,
  type ReleaseAgeDeps,
} from './retry.js';
import { getDependencySources } from '../dependencies/sources.js';

const HELP =
  '  help: Run the install interactively to approve these picks, add them to minimumReleaseAgeExclude in pnpm-workspace.yaml, or wait for the packages to mature (move referenceTime forward if it is set).';

/** pnpm 12.27.0's output for the given `[name@version, publish time]` rows, as captured on 2026-12-16. */
function tooYoung(...rows: [target: string, publishedAt: string][]): string {
  const count = rows.length === 1 ? '1 version does' : `${String(rows.length)} versions do`;
  return [
    'Progress: resolved 1, reused 0, downloaded 0, added 0',
    'Error: ERR_PNPM_NO_MATURE_MATCHING_VERSION',
    '',
    '  × installing dependencies',
    `  ╰─▶ ${count} not meet the minimumReleaseAge constraint:`,
    ...rows.map(
      ([target, at]) =>
        `        ${target} was published at ${at}, within the minimumReleaseAge cutoff (2026-11-10T16:06:52.000Z)`,
    ),
    HELP,
    '',
  ].join('\n');
}

const CORE: [string, string] = ['@sentry/core@11.12.0', '2026-11-10T16:07:00.457Z'];
const SERVER_UTILS: [string, string] = ['@sentry/server-utils@11.12.0', '2026-11-10T16:09:07.113Z'];
const CORE_TOO_YOUNG = tooYoung(CORE);
const SERVER_UTILS_TOO_YOUNG = tooYoung(SERVER_UTILS);
const SEVEN_DAYS_MINUTES = 10_080;

const core = { name: '@sentry/core', version: '11.12.0', publishedAt: new Date(CORE[1]) };
const serverUtils = { name: '@sentry/server-utils', version: '11.12.0', publishedAt: new Date(SERVER_UTILS[1]) };

describe('parseImmatureVersions', () => {
  it("reads the one version pnpm's message names, with its publish time", () => {
    expect(parseImmatureVersions(CORE_TOO_YOUNG)).toEqual([core]);
  });

  it('reads every version the message names', () => {
    expect(parseImmatureVersions(tooYoung(CORE, SERVER_UTILS))).toEqual([core, serverUtils]);
  });

  it("reads pnpm's coloured output, as printed with FORCE_COLOR set", () => {
    const coloured = [
      'Error: \u001b[31mERR_PNPM_NO_MATURE_MATCHING_VERSION\u001b[0m',
      '',
      '  \u001b[31m×\u001b[0m installing dependencies',
      '\u001b[31m  ╰─▶ \u001b[0m1 version does not meet the minimumReleaseAge constraint:',
      '\u001b[31m      \u001b[0m  @sentry/core@11.12.0 was published at 2026-11-10T16:07:00.457Z, within the minimumReleaseAge cutoff (2026-11-10T16:06:52.000Z)',
      `\u001b[36m  help: \u001b[0m${HELP.slice('  help: '.length)}`,
    ].join('\n');
    expect(parseImmatureVersions(coloured)).toEqual([core]);
  });

  it('reads a message wrapped to a terminal 80 columns wide', () => {
    const wrapped = [
      'Error: ERR_PNPM_NO_MATURE_MATCHING_VERSION',
      '',
      '  × installing dependencies',
      '  ╰─▶ 1 version does not meet the minimumReleaseAge constraint:',
      '        is-number@7.0.0 was published at 2018-07-04T15:08:58.238Z, within the',
      '      minimumReleaseAge cutoff (1836-10-02T05:05:27.189Z)',
    ].join('\n');
    expect(parseImmatureVersions(wrapped)).toEqual([
      { name: 'is-number', version: '7.0.0', publishedAt: new Date('2018-07-04T15:08:58.238Z') },
    ]);
  });

  it.each([
    ['another error', '[ERR_PNPM_FETCH_404] GET https://registry.npmjs.org/nope: Not Found - 404'],
    ['no error at all', 'Progress: resolved 10, reused 0, downloaded 0, added 0'],
    [
      "pnpm 11.1.2's form, which carries no publish time",
      '[ERR_PNPM_NO_MATURE_MATCHING_VERSION] Version 11.12.0 (released 6 days ago) of @sentry/core does not meet the minimumReleaseAge constraint',
    ],
    ['a list shorter than its count', tooYoung(CORE, SERVER_UTILS).replace(/^.*server-utils.*\n/m, '')],
    ['an unreadable publish time', tooYoung(['pkg@1.0.0', 'yesterday'])],
    [
      'the code beside another error code',
      `${CORE_TOO_YOUNG}\n[ERR_PNPM_PEER_DEP_ISSUES] Unmet peer dependencies`,
    ],
  ])('returns undefined for %s', (_label, output) => {
    expect(parseImmatureVersions(output)).toBeUndefined();
  });
});

describe('releaseAgeWaitMs', () => {
  const publishedAt = new Date('2026-11-10T16:07:00.457Z');

  it('waits until publish time plus the gate, plus the settle margin', () => {
    const now = new Date('2026-11-17T16:06:52.000Z');
    expect(releaseAgeWaitMs({ publishedAt, gateMinutes: SEVEN_DAYS_MINUTES, now })).toBe(
      8_457 + RELEASE_AGE_SETTLE_MS,
    );
  });

  it('takes the gate it is given, not a fixed seven days', () => {
    const now = new Date('2026-11-10T17:06:00.457Z');
    expect(releaseAgeWaitMs({ publishedAt, gateMinutes: 60, now })).toBe(
      60_000 + RELEASE_AGE_SETTLE_MS,
    );
  });

  it('waits only the settle margin once the gate is already passed', () => {
    const now = new Date('2026-11-18T00:00:00.000Z');
    expect(releaseAgeWaitMs({ publishedAt, gateMinutes: SEVEN_DAYS_MINUTES, now })).toBe(
      RELEASE_AGE_SETTLE_MS,
    );
  });
});

/** A fake clock whose sleep advances it, a gate and an install queue, all in memory. */
function harness(options: {
  start: string;
  attempts: InstallResult[];
  gateMinutes?: number | Error;
}) {
  let now = new Date(options.start).getTime();
  const sleeps: number[] = [];
  const logs: string[] = [];
  let lookups = 0;
  let calls = 0;
  const deps: ReleaseAgeDeps = {
    now: () => new Date(now),
    sleep: (ms) => {
      sleeps.push(ms);
      now += ms;
      return Promise.resolve();
    },
    gateMinutes: () => {
      lookups += 1;
      const gate = options.gateMinutes ?? SEVEN_DAYS_MINUTES;
      return gate instanceof Error ? Promise.reject(gate) : Promise.resolve(gate);
    },
    log: (line) => {
      logs.push(line);
    },
  };
  const install = (): Promise<InstallResult> => {
    const result = options.attempts[calls];
    calls += 1;
    if (result === undefined) throw new Error(`unexpected install attempt ${String(calls)}`);
    return Promise.resolve(result);
  };
  return { deps, install, sleeps, logs, lookups: () => lookups, calls: () => calls };
}

const ok: InstallResult = { exitCode: 0, output: 'Done' };
const fail = (output: string): InstallResult => ({ exitCode: 1, output });

describe('installWithReleaseAgeRetry', () => {
  it('runs the install once when it succeeds', async () => {
    const h = harness({ start: '2026-11-17T16:06:52Z', attempts: [ok] });
    expect(await installWithReleaseAgeRetry(h.install, h.deps)).toBe(ok);
    expect(h.calls()).toBe(1);
    expect(h.sleeps).toEqual([]);
    expect(h.lookups()).toBe(0);
  });

  it('waits for the named version to pass the gate, then retries', async () => {
    const h = harness({ start: '2026-11-17T16:06:52Z', attempts: [fail(CORE_TOO_YOUNG), ok] });
    expect(await installWithReleaseAgeRetry(h.install, h.deps)).toBe(ok);
    expect(h.calls()).toBe(2);
    expect(h.sleeps).toEqual([8_457 + RELEASE_AGE_SETTLE_MS]);
    expect(h.logs).toEqual([
      'waiting 14 s for @sentry/core@11.12.0 to pass the release-age gate, then retrying the install (attempt 2 of 4)',
    ]);
  });

  it('times the wait by the gate the config gives, not a fixed seven days', async () => {
    // A one-day gate: core 11.12.0 (published 2026-11-10T16:07:00.457Z) passed it on 11-11.
    const h = harness({
      start: '2026-11-11T16:06:00.457Z',
      attempts: [fail(CORE_TOO_YOUNG), ok],
      gateMinutes: 1_440,
    });
    expect(await installWithReleaseAgeRetry(h.install, h.deps)).toBe(ok);
    expect(h.sleeps).toEqual([60_000 + RELEASE_AGE_SETTLE_MS]);
  });

  // @sentry/core 11.12.0 cleared a 7-day gate at 16:07:00Z and its sibling @sentry/server-utils 11.12.0 at 16:09:07Z.
  it('waits once for every version named, until the last of them passes', async () => {
    const h = harness({ start: '2026-11-17T16:06:52Z', attempts: [fail(tooYoung(SERVER_UTILS, CORE)), ok] });
    expect(await installWithReleaseAgeRetry(h.install, h.deps)).toBe(ok);
    expect(h.sleeps).toEqual([135_113 + RELEASE_AGE_SETTLE_MS]);
    expect(h.logs).toEqual([
      'waiting 141 s for @sentry/server-utils@11.12.0, @sentry/core@11.12.0 to pass the release-age gate, then retrying the install (attempt 2 of 4)',
    ]);
  });

  it('waits again when the retry names a different package, and the third attempt succeeds', async () => {
    const h = harness({
      start: '2026-11-17T16:06:52Z',
      attempts: [fail(CORE_TOO_YOUNG), fail(SERVER_UTILS_TOO_YOUNG), ok],
    });
    expect(await installWithReleaseAgeRetry(h.install, h.deps)).toBe(ok);
    expect(h.calls()).toBe(3);
    // The second wait runs from where the first left the clock: 16:07:05.457Z to 16:09:07.113Z.
    expect(h.sleeps).toEqual([8_457 + RELEASE_AGE_SETTLE_MS, 121_656 + RELEASE_AGE_SETTLE_MS]);
    expect(h.logs[1]).toBe(
      'waiting 127 s for @sentry/server-utils@11.12.0 to pass the release-age gate, then retrying the install (attempt 3 of 4)',
    );
  });

  it('fails at once, with the retry output, when the same package is named again', async () => {
    const again = fail(CORE_TOO_YOUNG);
    const h = harness({ start: '2026-11-17T16:06:52Z', attempts: [fail(CORE_TOO_YOUNG), again] });
    expect(await installWithReleaseAgeRetry(h.install, h.deps)).toBe(again);
    expect(h.calls()).toBe(2);
    expect(h.sleeps).toHaveLength(1);
    expect(h.logs[1]).toBe('not waiting for @sentry/core@11.12.0 again: it was already waited for');
  });

  it(`stops after ${String(MAX_INSTALL_ATTEMPTS)} installs`, async () => {
    const versions = ['1.0.0', '1.0.1', '1.0.2', '1.0.3'];
    const attempts = versions.map((v) => fail(tooYoung([`pkg@${v}`, '2026-11-10T16:07:00.000Z'])));
    const h = harness({ start: '2026-11-17T16:06:00Z', attempts });
    expect(await installWithReleaseAgeRetry(h.install, h.deps)).toBe(attempts[3]);
    expect(h.calls()).toBe(MAX_INSTALL_ATTEMPTS);
    expect(h.sleeps).toHaveLength(MAX_INSTALL_ATTEMPTS - 1);
    expect(h.logs.at(-1)).toBe('not waiting for pkg@1.0.3: the install already ran 4 times');
  });

  it('fails at once when the wait would pass the limit', async () => {
    const first = fail(CORE_TOO_YOUNG);
    // 11 minutes before core clears the gate.
    const h = harness({ start: '2026-11-17T15:56:00Z', attempts: [first] });
    expect(await installWithReleaseAgeRetry(h.install, h.deps)).toBe(first);
    expect(h.sleeps).toEqual([]);
    expect(h.logs).toEqual([
      'not waiting for @sentry/core@11.12.0: it passes the release-age gate in 666 s, past the 600 s limit',
    ]);
  });

  it('counts the limit over every wait, not each wait alone', async () => {
    const second = fail(tooYoung(['@sentry/server-utils@11.12.0', '2026-11-10T16:13:00.000Z']));
    // Core clears in 6 min; server-utils 6 min after that would bring the total past 10 min…
    const h = harness({
      start: '2026-11-17T16:01:00Z',
      attempts: [fail(tooYoung(['@sentry/core@11.12.0', '2026-11-10T16:07:00.000Z'])), second],
    });
    expect(await installWithReleaseAgeRetry(h.install, h.deps)).toBe(second);
    expect(h.sleeps).toHaveLength(1);
    expect(h.sleeps.reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(RELEASE_AGE_WAIT_LIMIT_MS);
    // …so it fails on the second error instead of waiting on.
    expect(h.calls()).toBe(2);
    expect(h.logs[1]).toBe(
      'not waiting for @sentry/server-utils@11.12.0: it passes the release-age gate in 360 s, ' +
        'past the 600 s limit after 365 s of waiting',
    );
  });

  it.each([
    [
      'another error',
      fail('[ERR_PNPM_FETCH_404] GET https://registry.npmjs.org/nope: Not Found - 404'),
    ],
    ['an unparseable message', fail('Error: ERR_PNPM_NO_MATURE_MATCHING_VERSION')],
    ['a failure with no output', fail('')],
  ])('passes %s through untouched, with no lookup and no wait', async (_label, result) => {
    const h = harness({ start: '2026-11-17T16:06:52Z', attempts: [result] });
    expect(await installWithReleaseAgeRetry(h.install, h.deps)).toBe(result);
    expect(h.calls()).toBe(1);
    expect(h.lookups()).toBe(0);
    expect(h.sleeps).toEqual([]);
  });

  it('passes the error through when the gate cannot be read', async () => {
    const first = fail(CORE_TOO_YOUNG);
    const h = harness({
      start: '2026-11-17T16:06:52Z',
      attempts: [first],
      gateMinutes: new Error('no gate'),
    });
    expect(await installWithReleaseAgeRetry(h.install, h.deps)).toBe(first);
    expect(h.calls()).toBe(1);
    expect(h.sleeps).toEqual([]);
    expect(h.logs).toEqual(['not waiting for @sentry/core@11.12.0: no gate']);
  });
});

describe('the parsed message form', () => {
  // The fixtures above are pnpm 12.27.0's form. A scaffold pnpm bump must re-capture them and re-check the parser, so
  // it turns this red.
  it('belongs to the pnpm version scaffolds pin', async () => {
    const { packageManager } = await getDependencySources();
    expect(/^pnpm@([^+]+)/.exec(packageManager)?.[1]).toBe(PARSED_PNPM_VERSION);
  });
});
