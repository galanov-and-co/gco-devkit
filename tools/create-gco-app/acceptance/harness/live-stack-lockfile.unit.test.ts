import { EventEmitter } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';

const { spawn } = vi.hoisted(() => ({ spawn: vi.fn() }));
vi.mock('node:child_process', () => ({ spawn }));

import { regenerateLockfile } from './live-stack.js';
import { TOO_YOUNG, fakeReleaseAge } from '../../src/release-age/fake-deps.js';

// A child that exits 0 at once, with no output.
function exitingChild(): EventEmitter {
  const child = Object.assign(new EventEmitter(), {
    stdout: new EventEmitter(),
    stderr: new EventEmitter(),
    kill: vi.fn(),
  });
  setImmediate(() => child.emit('close', 0));
  return child;
}

describe("regenerateLockfile resolves under the scaffold's own maturity gate", () => {
  afterEach(() => {
    spawn.mockReset();
  });

  it('passes pnpm no config flag and no environment of its own', async () => {
    spawn.mockImplementation(exitingChild);
    // Taken before the call, so a write to `process.env` inside it shows up as a
    // difference instead of moving the expectation along with it.
    const runEnv = { ...process.env };
    await regenerateLockfile('/scaffold');
    // The whole call, pinned: a `--config.minimum-release-age=0` in the argv, an
    // `env` option or a write to `process.env` would relax the gate for this
    // command alone, and no row can observe that once the lockfile is written. The
    // child gets the run's own environment, unchanged.
    expect(spawn.mock.calls).toEqual([
      [
        'pnpm',
        ['install', '--lockfile-only', '--ignore-scripts'],
        // stdin closed so a prompt fails at once (gco-devkit#1272); it touches no config or env.
        { cwd: '/scaffold', env: runEnv, shell: false, stdio: ['ignore', 'pipe', 'pipe'] },
      ],
    ]);
    expect(process.env).toEqual(runEnv);
  });
});

// A child that prints `output` on stdout and exits with `code`.
function childPrinting(output: string, code: number): () => EventEmitter {
  return () => {
    const child = Object.assign(new EventEmitter(), {
      stdout: new EventEmitter(),
      stderr: new EventEmitter(),
      kill: vi.fn(),
    });
    setImmediate(() => {
      child.stdout.emit('data', Buffer.from(output));
      child.emit('close', code);
    });
    return child;
  };
}

describe('regenerateLockfile waits out the release-age race (gco-devkit#1372)', () => {
  afterEach(() => {
    spawn.mockReset();
  });

  it('retries the identical command once the named version passes the gate', async () => {
    spawn.mockImplementationOnce(childPrinting(TOO_YOUNG, 1)).mockImplementationOnce(exitingChild);
    const { deps, sleeps } = fakeReleaseAge();
    await regenerateLockfile('/scaffold', deps);
    expect(spawn).toHaveBeenCalledTimes(2);
    expect(spawn.mock.calls[1]).toEqual(spawn.mock.calls[0]);
    expect(sleeps).toHaveLength(1);
  });

  it('throws with the original output on any other error, without retrying', async () => {
    const other = '[ERR_PNPM_FETCH_404] GET https://registry.npmjs.org/nope: Not Found - 404';
    spawn.mockImplementationOnce(childPrinting(other, 1));
    const { deps, sleeps } = fakeReleaseAge();
    await expect(regenerateLockfile('/scaffold', deps)).rejects.toThrow(other);
    expect(spawn).toHaveBeenCalledTimes(1);
    expect(sleeps).toEqual([]);
  });
});
