import { afterEach, describe, expect, it, vi } from 'vitest';

const { execFile } = vi.hoisted(() => ({ execFile: vi.fn() }));
vi.mock('node:child_process', () => ({ execFile }));

import { nodeReleaseAgeDeps, parseGateMinutes, parsePublishTime } from './node-deps.js';

/** An `execFile` stand-in that calls back with `stdout`, as `promisify` expects. */
function answering(stdout: string) {
  return (...args: unknown[]) => {
    const callback = args.at(-1) as (error: null, result: { stdout: string; stderr: string }) => void;
    callback(null, { stdout, stderr: '' });
  };
}

describe('parseGateMinutes', () => {
  it('reads the minutes pnpm prints', () => {
    expect(parseGateMinutes('10080\n')).toBe(10_080);
  });

  it.each(['undefined\n', '', '7d', '-1'])('refuses %j', (stdout) => {
    expect(() => parseGateMinutes(stdout)).toThrow(/not a number of minutes/);
  });
});

describe('parsePublishTime', () => {
  const timeMap = JSON.stringify({
    created: '2019-02-26T11:45:21.738Z',
    '11.12.0': '2026-11-10T16:07:00.457Z',
    '11.13.0': '2026-11-16T16:30:08.495Z',
  });

  it("picks the version's entry from the time map", () => {
    expect(parsePublishTime(timeMap, '11.12.0')).toEqual(new Date('2026-11-10T16:07:00.457Z'));
  });

  it.each([
    ['a version the map lacks', timeMap, '9.9.9'],
    ['a bare string', '"2026-11-10T16:07:00.457Z"', '11.12.0'],
    ['an unparseable date', JSON.stringify({ '11.12.0': 'soon' }), '11.12.0'],
  ])('refuses %s', (_label, stdout, version) => {
    expect(() => parsePublishTime(stdout, version)).toThrow(/no publish time/);
  });
});

describe('nodeReleaseAgeDeps asks pnpm itself', () => {
  afterEach(() => {
    execFile.mockReset();
  });

  // A wrong key or argument degrades silently into the old failure (`config get` of an unknown key prints
  // `undefined`), so the exact commands are pinned.
  it('reads the gate with `pnpm config get minimumReleaseAge` where the install ran', async () => {
    execFile.mockImplementation(answering('10080\n'));
    const env = { PATH: '/bin' };
    expect(await nodeReleaseAgeDeps({ cwd: '/project', env, log: vi.fn() }).gateMinutes()).toBe(10_080);
    expect(execFile.mock.calls[0]?.slice(0, 3)).toEqual([
      'pnpm',
      ['config', 'get', 'minimumReleaseAge'],
      { cwd: '/project', env, encoding: 'utf-8', timeout: 60_000 },
    ]);
  });

  it('reads the publish time with `pnpm view <name>@<version> time --json`', async () => {
    execFile.mockImplementation(answering(JSON.stringify({ '11.12.0': '2026-11-10T16:07:00.457Z' })));
    const deps = nodeReleaseAgeDeps({ cwd: '/project', log: vi.fn() });
    expect(await deps.publishedAt('@sentry/core', '11.12.0')).toEqual(new Date('2026-11-10T16:07:00.457Z'));
    expect(execFile.mock.calls[0]?.slice(0, 2)).toEqual(['pnpm', ['view', '@sentry/core@11.12.0', 'time', '--json']]);
  });
});
