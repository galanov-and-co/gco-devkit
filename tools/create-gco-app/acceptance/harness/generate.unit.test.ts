import { afterEach, describe, expect, it, vi } from 'vitest';
import { runCommand } from './exec.js';
import { runLockfileOnly } from './generate.js';

vi.mock('./exec.js', () => ({
  runCommand: vi.fn(() => Promise.resolve({ exitCode: 0, output: '', stdout: '', stderr: '' })),
}));

describe("runLockfileOnly resolves under the scaffold's own maturity gate", () => {
  afterEach(() => {
    vi.mocked(runCommand).mockClear();
  });

  it('passes pnpm no config flag and no environment of its own', async () => {
    await runLockfileOnly('/scaffold');
    // The whole call, pinned: a `--config.minimum-release-age=0` in the argv or an
    // `env` in the options would relax the gate for this command alone, and no row
    // can observe that once the lockfile is written.
    expect(vi.mocked(runCommand).mock.calls).toEqual([
      [
        'pnpm',
        ['install', '--lockfile-only', '--ignore-scripts'],
        { cwd: '/scaffold', timeout: 600_000 },
      ],
    ]);
  });
});
