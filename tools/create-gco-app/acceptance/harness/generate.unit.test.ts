import { afterEach, describe, expect, it, vi } from 'vitest';
import { runCommand, type CommandResult } from './exec.js';
import { runLockfileOnly } from './generate.js';
import { TOO_YOUNG, fakeReleaseAge } from '../../src/release-age/fake-deps.js';

// `runCommand` hands the child `process.env` as it is at spawn time, so the mock
// records it at call time: a value set before the call and restored after it
// still shows here.
const { envAtCall } = vi.hoisted(() => ({ envAtCall: [] as NodeJS.ProcessEnv[] }));
vi.mock('./exec.js', () => ({
  runCommand: vi.fn(() => {
    envAtCall.push({ ...process.env });
    return Promise.resolve({ exitCode: 0, output: '', stdout: '', stderr: '' });
  }),
}));

describe("runLockfileOnly resolves under the scaffold's own maturity gate", () => {
  afterEach(() => {
    vi.mocked(runCommand).mockClear();
    envAtCall.length = 0;
  });

  it('passes pnpm no config flag and no environment of its own', async () => {
    const runEnv = { ...process.env };
    await runLockfileOnly('/scaffold');
    // The whole call, pinned: a `--config.minimum-release-age=0` in the argv, an
    // `env` in the options or a write to `process.env`, even one restored after the
    // call, would relax the gate for this command alone, and no row can observe that
    // once the lockfile is written.
    expect(vi.mocked(runCommand).mock.calls).toEqual([
      [
        'pnpm',
        ['install', '--lockfile-only', '--ignore-scripts'],
        { cwd: '/scaffold', timeout: 600_000 },
      ],
    ]);
    expect(envAtCall).toEqual([runEnv]);
    expect(process.env).toEqual(runEnv);
  });
});

function failed(output: string): CommandResult {
  return { exitCode: 1, output, stdout: output, stderr: '', timedOut: false, command: 'pnpm install', cwd: '/scaffold' };
}

describe('runLockfileOnly waits out the release-age race (gco-devkit#1372)', () => {
  afterEach(() => {
    vi.mocked(runCommand).mockClear();
    envAtCall.length = 0;
  });

  it('retries the identical command once the named version passes the gate', async () => {
    vi.mocked(runCommand).mockImplementationOnce(() =>
      Promise.resolve(failed(TOO_YOUNG)),
    );
    const { deps, sleeps } = fakeReleaseAge();
    await runLockfileOnly('/scaffold', deps);
    const call = ['pnpm', ['install', '--lockfile-only', '--ignore-scripts'], { cwd: '/scaffold', timeout: 600_000 }];
    expect(vi.mocked(runCommand).mock.calls).toEqual([call, call]);
    expect(sleeps).toHaveLength(1);
  });

  it('throws with the original output on any other error, without retrying', async () => {
    const other = '[ERR_PNPM_FETCH_404] GET https://registry.npmjs.org/nope: Not Found - 404';
    vi.mocked(runCommand).mockImplementationOnce(() =>
      Promise.resolve(failed(other)),
    );
    const { deps, sleeps } = fakeReleaseAge();
    await expect(runLockfileOnly('/scaffold', deps)).rejects.toThrow(other);
    expect(vi.mocked(runCommand)).toHaveBeenCalledTimes(1);
    expect(sleeps).toEqual([]);
  });
});
