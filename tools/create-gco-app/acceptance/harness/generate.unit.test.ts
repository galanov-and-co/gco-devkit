import { afterEach, describe, expect, it, vi } from 'vitest';
import { runCommand } from './exec.js';
import { runLockfileOnly } from './generate.js';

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
