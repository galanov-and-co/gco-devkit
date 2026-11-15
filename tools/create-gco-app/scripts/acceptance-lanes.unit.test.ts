import { execFile } from 'node:child_process';
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TSX = path.join(PACKAGE_ROOT, 'node_modules', '.bin', 'tsx');

// A `pnpm` on PATH that prints the script it was asked to run and the lane count it saw,
// and exits 1 when that script is FAKE_PNPM_FAIL.
const FAKE_PNPM = `#!/bin/sh
echo "ran $3 lanes=\${GCO_ACCEPTANCE_CONCURRENT_LANES-<unset>}"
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

function runLanes(extra: NodeJS.ProcessEnv): Promise<{ code: number; stdout: string }> {
  const env: NodeJS.ProcessEnv = { ...process.env, PATH: `${bin}${path.delimiter}${process.env['PATH'] ?? ''}` };
  delete env['GCO_ACCEPTANCE_CONCURRENT_LANES'];
  delete env['FAKE_PNPM_FAIL'];
  return new Promise((resolve) => {
    execFile(TSX, ['scripts/acceptance-lanes.ts'], { cwd: PACKAGE_ROOT, env: { ...env, ...extra } }, (err, stdout) => {
      resolve({ code: err ? Number(err.code ?? 1) : 0, stdout });
    });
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
});
