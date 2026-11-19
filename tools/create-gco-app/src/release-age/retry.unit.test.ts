import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import {
  MAX_INSTALL_ATTEMPTS,
  PARSED_PNPM_VERSION,
  RELEASE_AGE_SETTLE_MS,
  RELEASE_AGE_WAIT_LIMIT_MS,
  installWithReleaseAgeRetry,
  parseImmatureVersion,
  releaseAgeWaitMs,
  type InstallResult,
  type ReleaseAgeDeps,
} from './retry.js';

// pnpm 11.1.2's output on 2026-11-17, the CI timestamps stripped and the scaffold path replaced.
const CORE_TOO_YOUNG = [
  'Progress: resolved 1355, reused 0, downloaded 0, added 0',
  '/scaffold/frontend/admin:',
  '[ERR_PNPM_NO_MATURE_MATCHING_VERSION] Version 11.12.0 (released 6 days ago) of @sentry/core does not meet the minimumReleaseAge constraint',
  '',
  'This error happened while installing the dependencies of lighthouse@13.6.0',
  ' at @sentry/node@11.12.0',
  '',
  'The latest release of @sentry/core is "11.13.0". Published at 11/16/2026 4:30:08 PM',
  '',
  'Other releases are:',
  '  * v7: 7.120.4 published at 7/29/2025',
].join('\n');

const SERVER_UTILS_TOO_YOUNG = [
  'Progress: resolved 1366, reused 0, downloaded 0, added 0',
  '/scaffold/frontend/admin:',
  '[ERR_PNPM_NO_MATURE_MATCHING_VERSION] Version 11.12.0 (released 7 days ago) of @sentry/server-utils does not meet the minimumReleaseAge constraint',
  '',
  'This error happened while installing the dependencies of lighthouse@13.6.0',
  ' at @sentry/node@11.12.0',
].join('\n');

// The registry's publish times for the two packages (publish-times.txt in the run's evidence).
const PUBLISHED: Record<string, string> = {
  '@sentry/core@11.12.0': '2026-11-10T16:07:00.457Z',
  '@sentry/server-utils@11.12.0': '2026-11-10T16:09:07.113Z',
};
const SEVEN_DAYS_MINUTES = 10_080;

const PNPM_12_TOO_YOUNG = [
  'Error: ERR_PNPM_NO_MATURE_MATCHING_VERSION',
  '',
  '  × installing dependencies',
  '  ╰─▶ 1 version does not meet the minimumReleaseAge constraint:',
  '        is-number@7.0.0 was published at 2018-07-04T15:08:58.238Z, within the',
  '      minimumReleaseAge cutoff (1836-10-02T05:05:27.189Z)',
].join('\n');

describe('parseImmatureVersion', () => {
  it("reads the package and version from pnpm's message", () => {
    expect(parseImmatureVersion(CORE_TOO_YOUNG)).toEqual({
      name: '@sentry/core',
      version: '11.12.0',
    });
    expect(parseImmatureVersion(SERVER_UTILS_TOO_YOUNG)).toEqual({
      name: '@sentry/server-utils',
      version: '11.12.0',
    });
  });

  it("reads pnpm's coloured output, as printed with FORCE_COLOR set", () => {
    const coloured =
      '\u001b[41m\u001b[31m[\u001b[39m\u001b[49m\u001b[41m\u001b[30mERR_PNPM_NO_MATURE_MATCHING_VERSION\u001b[39m\u001b[49m' +
      '\u001b[41m\u001b[31m]\u001b[39m\u001b[49m \u001b[31mVersion 11.13.0 (released 2 days ago) of ' +
      '@sentry/server-runtime-injection does not meet the minimumReleaseAge constraint\u001b[39m';
    expect(parseImmatureVersion(coloured)).toEqual({
      name: '@sentry/server-runtime-injection',
      version: '11.13.0',
    });
  });

  it('reads an unscoped package and a prerelease version', () => {
    expect(
      parseImmatureVersion(
        '[ERR_PNPM_NO_MATURE_MATCHING_VERSION] Version 7.4.26-rc.1 (released 1 hour ago) of tldts-core does not meet the minimumReleaseAge constraint',
      ),
    ).toEqual({ name: 'tldts-core', version: '7.4.26-rc.1' });
  });

  it.each([
    ['another error', '[ERR_PNPM_FETCH_404] GET https://registry.npmjs.org/nope: Not Found - 404'],
    ['no error at all', 'Progress: resolved 10, reused 0, downloaded 0, added 0'],
    // pnpm 11.28's form lists several versions and names no single one.
    [
      'the several-versions form',
      '[ERR_PNPM_NO_MATURE_MATCHING_VERSION] 4 versions do not meet the minimumReleaseAge constraint:',
    ],
    // pnpm 12.19's form, as captured: it names the version and its publish time in another, wrapped shape, which
    // this parser is pinned to 11.1.2 and must not read.
    ['the pnpm 12.19 form', PNPM_12_TOO_YOUNG],
    [
      'the code beside another error code',
      `${CORE_TOO_YOUNG}\n[ERR_PNPM_PEER_DEP_ISSUES] Unmet peer dependencies`,
    ],
    ['two different packages named', `${CORE_TOO_YOUNG}\n${SERVER_UTILS_TOO_YOUNG}`],
  ])('returns undefined for %s', (_label, output) => {
    expect(parseImmatureVersion(output)).toBeUndefined();
  });

  it('accepts the same package named twice (two projects of one workspace)', () => {
    expect(parseImmatureVersion(`${CORE_TOO_YOUNG}\n${CORE_TOO_YOUNG}`)).toEqual({
      name: '@sentry/core',
      version: '11.12.0',
    });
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

/** A fake clock whose sleep advances it, and a registry and install queue, all in memory. */
function harness(options: {
  start: string;
  attempts: InstallResult[];
  gateMinutes?: number | Error;
  published?: Record<string, string | Error>;
}) {
  let now = new Date(options.start).getTime();
  const sleeps: number[] = [];
  const logs: string[] = [];
  const lookups: string[] = [];
  let calls = 0;
  const deps: ReleaseAgeDeps = {
    now: () => new Date(now),
    sleep: (ms) => {
      sleeps.push(ms);
      now += ms;
      return Promise.resolve();
    },
    gateMinutes: () => {
      const gate = options.gateMinutes ?? SEVEN_DAYS_MINUTES;
      return gate instanceof Error ? Promise.reject(gate) : Promise.resolve(gate);
    },
    publishedAt: (name, version) => {
      lookups.push(`${name}@${version}`);
      const at = (options.published ?? PUBLISHED)[`${name}@${version}`];
      if (at === undefined) return Promise.reject(new Error(`no time for ${name}@${version}`));
      return at instanceof Error ? Promise.reject(at) : Promise.resolve(new Date(at));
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
  return { deps, install, sleeps, logs, lookups, calls: () => calls };
}

const ok: InstallResult = { exitCode: 0, output: 'Done' };
const fail = (output: string): InstallResult => ({ exitCode: 1, output });

describe('installWithReleaseAgeRetry', () => {
  it('runs the install once when it succeeds', async () => {
    const h = harness({ start: '2026-11-17T16:06:52Z', attempts: [ok] });
    expect(await installWithReleaseAgeRetry(h.install, h.deps)).toBe(ok);
    expect(h.calls()).toBe(1);
    expect(h.sleeps).toEqual([]);
    expect(h.lookups).toEqual([]);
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

  // 2026-11-17: @sentry/core 11.12.0 cleared the gate at 16:07:00Z and its sibling
  // @sentry/server-utils 11.12.0 at 16:09:07Z. A job failing on core at 16:06:52Z
  // fails its first retry on server-utils, which is why the retry is not once only.
  it('waits again when the retry names a different package, and the third attempt succeeds', async () => {
    const h = harness({
      start: '2026-11-17T16:06:52Z',
      attempts: [fail(CORE_TOO_YOUNG), fail(SERVER_UTILS_TOO_YOUNG), ok],
    });
    expect(await installWithReleaseAgeRetry(h.install, h.deps)).toBe(ok);
    expect(h.calls()).toBe(3);
    expect(h.lookups).toEqual(['@sentry/core@11.12.0', '@sentry/server-utils@11.12.0']);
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
    const tooYoung = versions.map((v) =>
      fail(
        `[ERR_PNPM_NO_MATURE_MATCHING_VERSION] Version ${v} (released 6 days ago) of pkg does not meet the minimumReleaseAge constraint`,
      ),
    );
    const published = Object.fromEntries(
      versions.map((v) => [`pkg@${v}`, '2026-11-10T16:07:00.000Z']),
    );
    const h = harness({ start: '2026-11-17T16:06:00Z', attempts: tooYoung, published });
    expect(await installWithReleaseAgeRetry(h.install, h.deps)).toBe(tooYoung[3]);
    expect(h.calls()).toBe(MAX_INSTALL_ATTEMPTS);
    expect(h.sleeps).toHaveLength(MAX_INSTALL_ATTEMPTS - 1);
    expect(h.logs.at(-1)).toBe('not waiting for pkg@1.0.3: the install already ran 4 times');
  });

  it('fails at once when the wait would pass the limit', async () => {
    const first = fail(CORE_TOO_YOUNG);
    // 16 minutes before core clears the gate.
    const h = harness({ start: '2026-11-17T15:51:00Z', attempts: [first] });
    expect(await installWithReleaseAgeRetry(h.install, h.deps)).toBe(first);
    expect(h.sleeps).toEqual([]);
    expect(h.logs).toEqual([
      'not waiting for @sentry/core@11.12.0: it passes the release-age gate in 966 s, past the 900 s limit',
    ]);
  });

  it('counts the limit over every wait, not each wait alone', async () => {
    const second = fail(SERVER_UTILS_TOO_YOUNG);
    // Core clears in 10 min; server-utils 6 min after that would bring the total past 15 min…
    const published = {
      '@sentry/core@11.12.0': '2026-11-10T16:07:00.000Z',
      '@sentry/server-utils@11.12.0': '2026-11-10T16:13:00.000Z',
    };
    const h = harness({
      start: '2026-11-17T15:57:00Z',
      attempts: [fail(CORE_TOO_YOUNG), second],
      published,
    });
    expect(await installWithReleaseAgeRetry(h.install, h.deps)).toBe(second);
    expect(h.sleeps).toHaveLength(1);
    expect(h.sleeps.reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(RELEASE_AGE_WAIT_LIMIT_MS);
    // …so it fails on the second error instead of waiting on.
    expect(h.calls()).toBe(2);
    expect(h.logs[1]).toBe(
      'not waiting for @sentry/server-utils@11.12.0: it passes the release-age gate in 360 s, ' +
        'past the 900 s limit after 605 s of waiting',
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
    expect(h.lookups).toEqual([]);
    expect(h.sleeps).toEqual([]);
  });

  it('passes the error through when the registry lookup fails', async () => {
    const first = fail(CORE_TOO_YOUNG);
    const h = harness({
      start: '2026-11-17T16:06:52Z',
      attempts: [first],
      published: { '@sentry/core@11.12.0': new Error('registry unreachable') },
    });
    expect(await installWithReleaseAgeRetry(h.install, h.deps)).toBe(first);
    expect(h.calls()).toBe(1);
    expect(h.sleeps).toEqual([]);
    expect(h.logs).toEqual(['not waiting for @sentry/core@11.12.0: registry unreachable']);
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
  // The fixtures above are pnpm 11.1.2's single-version form; pnpm 11.28 and 12 print others the parser does not read
  // (it then fails as before). A scaffold pnpm bump must re-fixture and re-check the parser, so it turns this red.
  it('belongs to the pnpm version scaffolds pin', () => {
    const template = readFileSync(
      new URL('../../templates/root/package.json.eta', import.meta.url),
      'utf-8',
    );
    expect(/"packageManager": "pnpm@([^+"]+)/.exec(template)?.[1]).toBe(PARSED_PNPM_VERSION);
  });
});
