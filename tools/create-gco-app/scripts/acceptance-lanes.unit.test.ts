import { execFile } from 'node:child_process';
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TSX = path.join(PACKAGE_ROOT, 'node_modules', '.bin', 'tsx');

// A `pnpm` on PATH that prints the script it was asked to run and the lane count it saw.
const FAKE_PNPM = `#!/bin/sh
echo "ran $3 lanes=\${GCO_ACCEPTANCE_CONCURRENT_LANES-<unset>}"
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

describe('acceptance-lanes.ts', () => {
  it('starts both lanes, telling each that two lanes run at once', async () => {
    const env: NodeJS.ProcessEnv = { ...process.env, PATH: `${bin}${path.delimiter}${process.env['PATH'] ?? ''}` };
    delete env['GCO_ACCEPTANCE_CONCURRENT_LANES'];
    const { stdout } = await promisify(execFile)(TSX, ['scripts/acceptance-lanes.ts'], {
      cwd: PACKAGE_ROOT,
      env,
    });
    expect(stdout.split('\n').filter((line) => line.includes(' ran ')).sort()).toEqual([
      '[private] ran test:acceptance:private lanes=2',
      '[shared] ran test:acceptance:shared lanes=2',
    ]);
  });
});
