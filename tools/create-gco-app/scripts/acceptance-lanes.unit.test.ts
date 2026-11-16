import { execFile } from 'node:child_process';
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// tsx's CLI under this node, so a test's PATH needs no shell tools.
const TSX_CLI = path.join(PACKAGE_ROOT, 'node_modules', 'tsx', 'dist', 'cli.mjs');

// A `pnpm` on PATH that prints the script it was asked to run and the lane count it saw,
// writes one line to stderr, exits 1 when that script is FAKE_PNPM_FAIL, and kills itself
// with SIGKILL when it is FAKE_PNPM_KILL.
const FAKE_PNPM = `#!/bin/sh
echo "ran $3 lanes=\${GCO_ACCEPTANCE_CONCURRENT_LANES-<unset>}"
echo "stderr of $3" >&2
[ "$3" = "\${FAKE_PNPM_KILL-}" ] && kill -9 $$
[ "$3" = "\${FAKE_PNPM_FAIL-}" ] && exit 1
exit 0
`;

let bin: string;

beforeEach(async () => {
  bin = await mkdtemp(path.join(tmpdir(), 'acceptance-lanes-'));
  await writeFile(path.join(bin, 'pnpm'), FAKE_PNPM);
  await chmod(path.join(bin, 'pnpm'), 0o755);
});

afterEach(async () => {
  await rm(bin, { recursive: true, force: true });
});

interface LanesRun {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

function runLanes(extra: NodeJS.ProcessEnv, args: readonly string[] = []): Promise<LanesRun> {
  const env: NodeJS.ProcessEnv = { ...process.env, PATH: `${bin}${path.delimiter}${process.env['PATH'] ?? ''}` };
  for (const name of ['GCO_ACCEPTANCE_CONCURRENT_LANES', 'FAKE_PNPM_FAIL', 'FAKE_PNPM_KILL']) delete env[name];
  return new Promise((resolve) => {
    execFile(
      process.execPath,
      [TSX_CLI, 'scripts/acceptance-lanes.ts', ...args],
      { cwd: PACKAGE_ROOT, env: { ...env, ...extra } },
      (err, stdout, stderr) => {
        resolve({ code: err ? Number(err.code ?? 1) : 0, stdout, stderr });
      },
    );
  });
}

function ranLines(stdout: string): string[] {
  return stdout
    .split('\n')
    .filter((line) => line.includes(' ran '))
    .sort();
}

describe('acceptance-lanes.ts', () => {
  it('starts both lanes, telling each that two lanes run at once', async () => {
    const { code, stdout } = await runLanes({});
    expect(code).toBe(0);
    expect(ranLines(stdout)).toEqual([
      '[private] ran test:acceptance:private lanes=2',
      '[shared] ran test:acceptance:shared lanes=2',
    ]);
  });

  it('sets its own lane count over an exported one', async () => {
    const { stdout } = await runLanes({ GCO_ACCEPTANCE_CONCURRENT_LANES: '1' });
    expect(ranLines(stdout)).toEqual([
      '[private] ran test:acceptance:private lanes=2',
      '[shared] ran test:acceptance:shared lanes=2',
    ]);
  });

  it.each(['private', 'shared'])('exits 1 when only the %s lane fails', async (lane) => {
    const { code, stdout } = await runLanes({ FAKE_PNPM_FAIL: `test:acceptance:${lane}` });
    expect(code).toBe(1);
    expect(stdout).toContain(`[${lane}] exit 1`);
  });

  it.each(['private', 'shared'])('exits 1 when the %s lane is killed by a signal', async (lane) => {
    const { code, stdout } = await runLanes({ FAKE_PNPM_KILL: `test:acceptance:${lane}` });
    expect(code).toBe(1);
    expect(stdout).toContain(`[${lane}] exit 1`);
  });

  it('exits 1 when pnpm cannot start', async () => {
    // A PATH with no pnpm on it: neither lane's pnpm starts.
    await rm(path.join(bin, 'pnpm'));
    const { code, stdout, stderr } = await runLanes({ PATH: bin });
    expect(code).toBe(1);
    expect(stdout).toContain('[shared] exit 1');
    expect(stdout).toContain('[private] exit 1');
    expect(stderr).toContain('[shared] could not start');
  });

  it("forwards each lane's stderr, prefixed with the lane", async () => {
    const { stderr } = await runLanes({});
    expect(stderr).toContain('[shared] stderr of test:acceptance:shared');
    expect(stderr).toContain('[private] stderr of test:acceptance:private');
  });

  it('refuses arguments with exit 2 and starts no lane', async () => {
    const { code, stdout } = await runLanes({}, ['acceptance/tests/run-root-checks']);
    expect(code).toBe(2);
    expect(ranLines(stdout)).toEqual([]);
  });
});
