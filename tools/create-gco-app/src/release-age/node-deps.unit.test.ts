import { afterEach, describe, expect, it, vi } from 'vitest';

const { execFile } = vi.hoisted(() => ({ execFile: vi.fn() }));
vi.mock('node:child_process', () => ({ execFile }));

import { nodeReleaseAgeDeps, parseGateMinutes } from './node-deps.js';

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
});
