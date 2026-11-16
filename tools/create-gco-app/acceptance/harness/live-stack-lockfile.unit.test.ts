import { EventEmitter } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';

const { spawn } = vi.hoisted(() => ({ spawn: vi.fn() }));
vi.mock('node:child_process', () => ({ spawn }));

import { regenerateLockfile } from './live-stack.js';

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
