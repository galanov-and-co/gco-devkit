/**
 * `openapi-build --check` leaves dist/ exactly as it found it, and says so when it cannot (gco-devkit#1044).
 *
 * The check snapshots dist/, rebuilds it in place (lint → clean → bundle) and diffs. Each state it can end in is
 * driven here, asserting the exit code and dist/ byte for byte afterwards:
 *
 * - no drift on a built dist/, drift, and dist/ absent at checkout — the real binary and the real redocly;
 * - SIGTERM or SIGHUP to the check alone, SIGINT to its process group — the real binary, signalled while the bundle runs, after
 *   the build has already removed dist/;
 * - the build failing partway, and the restore failing because the snapshot is gone or because removing dist/ fails
 *   partway, with or without the check's own temp directory failing to go too — `runCheck` with a fake build
 *   (`fixtures/build-check-driver/driver.mjs`), since a real redocly cannot be made to reach these on demand.
 */

import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BUILD_BIN = path.resolve(__dirname, '../../bin/openapi-build.mjs');
const DRIVER = path.resolve(__dirname, 'fixtures/build-check-driver/driver.mjs');

/** One build's budget; a case's own timeout is the sum of the builds it can reach (vitest.integration.config.ts). */
const BUILD_TIMEOUT_MS = 60_000;

const REDOCLY_YAML = [
  'extends:',
  '  - minimal',
  'rules:',
  '  struct: off',
  '  no-empty-servers: off',
  '  no-unused-components: off',
  '',
].join('\n');

const COMMON_YAML =
  'openapi: 3.0.3\ninfo:\n  title: common\n  version: 0.0.1\ncomponents:\n  schemas: {}\n';

/** Four specs, so the bundle phase spans four redocly runs: a window wide enough to signal into. */
const SPECS = ['alpha', 'beta', 'gamma', 'delta'];

function spec(name: string): string {
  return [
    'openapi: 3.0.3',
    'info:',
    `  title: ${name}`,
    '  version: 0.0.1',
    'paths:',
    `  /${name}:`,
    '    get:',
    `      operationId: get_${name}`,
    '      responses:',
    "        '200':",
    '          description: ok',
    '',
  ].join('\n');
}

const CONFIG = [
  'components:',
  ...SPECS.flatMap((name) => [
    `  - name: ${name}`,
    `    path: services/${name}`,
    '    api:',
    `      openapi: ${name}.yaml`,
    `      prefix: /api/${name}`,
  ]),
  '',
].join('\n');

let fixtureDir: string;
let tmpDir: string;
let distDir: string;

beforeEach(() => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'openapi-build-check-restore-'));
  fixtureDir = path.join(root, 'openapi');
  tmpDir = path.join(root, 'tmp');
  distDir = path.join(fixtureDir, 'dist');
  fs.mkdirSync(fixtureDir);
  fs.mkdirSync(tmpDir);
  fs.writeFileSync(path.join(fixtureDir, 'redocly.yaml'), REDOCLY_YAML, 'utf8');
  fs.writeFileSync(path.join(fixtureDir, 'common.yaml'), COMMON_YAML, 'utf8');
  fs.writeFileSync(path.join(fixtureDir, 'config.yaml'), CONFIG, 'utf8');
  for (const name of SPECS)
    fs.writeFileSync(path.join(fixtureDir, `${name}.yaml`), spec(name), 'utf8');
});

afterEach(() => {
  fs.rmSync(path.dirname(fixtureDir), { recursive: true, force: true });
});

/** The check's own TMPDIR, so a case can see the snapshot it took and whether it was cleaned up. */
function env(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  return { ...process.env, TMPDIR: tmpDir, ...extra };
}

interface Run {
  status: number | null;
  signal: NodeJS.Signals | null;
  output: string;
}

function build(check: boolean): Run {
  const args = [BUILD_BIN, '--package-dir', fixtureDir, ...(check ? ['--check'] : [])];
  const result = spawnSync(process.execPath, args, {
    encoding: 'utf8',
    timeout: BUILD_TIMEOUT_MS,
    env: env(),
  });
  return {
    status: result.status,
    signal: result.signal,
    output: (result.stdout ?? '') + (result.stderr ?? ''),
  };
}

function driver(fake: string): Run {
  const result = spawnSync(process.execPath, [DRIVER, fixtureDir], {
    encoding: 'utf8',
    timeout: BUILD_TIMEOUT_MS,
    env: env({ FAKE_BUILD: fake }),
  });
  return {
    status: result.status,
    signal: result.signal,
    output: (result.stdout ?? '') + (result.stderr ?? ''),
  };
}

/** Snapshot directories the check left in its TMPDIR (tsx keeps its own cache there too). */
function snapshotsLeft(): string[] {
  return fs.readdirSync(tmpDir).filter((entry) => entry.startsWith('openapi-build-check-'));
}

/** Every entry under `dir` with its bytes and mode; `null` when `dir` does not exist. */
function tree(dir: string): Record<string, string> | null {
  if (!fs.existsSync(dir)) return null;
  const out: Record<string, string> = {};
  for (const entry of fs.readdirSync(dir, { recursive: true, withFileTypes: true })) {
    const full = path.join(entry.parentPath, entry.name);
    const key = path.relative(dir, full);
    const stat = fs.lstatSync(full);
    out[key] = entry.isDirectory()
      ? 'dir'
      : `${stat.mode.toString(8)} ${fs.readFileSync(full).toString('base64')}`;
  }
  return out;
}

/** The check's verdict line; redocly's own output names every spec, so the file names are read from it alone. */
function verdict(output: string): string {
  return output.split('\n').find((line) => line.startsWith('generated OpenAPI artifacts')) ?? '';
}

/** dist/ as committed: a full build, then one bundle hand-edited and one stray file, so a rebuild drifts. */
function primeDrifted(): Record<string, string> {
  const primed = build(false);
  expect(primed.status, primed.output).toBe(0);
  fs.appendFileSync(path.join(distDir, 'alpha.yaml'), '# hand edit\n');
  fs.writeFileSync(path.join(distDir, 'stray.txt'), 'not built\n');
  fs.unlinkSync(path.join(distDir, 'delta.yaml'));
  return tree(distDir)!;
}

describe('openapi-build --check restores dist/', () => {
  it(
    'passes on an up-to-date dist/, leaving it byte for byte and removing its snapshot',
    () => {
      const primed = build(false);
      expect(primed.status, primed.output).toBe(0);
      const before = tree(distDir);
      for (const name of SPECS) expect(Object.keys(before ?? {})).toContain(`${name}.yaml`);

      const result = build(true);

      expect(result.status, result.output).toBe(0);
      expect(verdict(result.output)).toBe('generated OpenAPI artifacts are up to date');
      expect(tree(distDir)).toEqual(before);
      expect(snapshotsLeft()).toEqual([]);
    },
    2 * BUILD_TIMEOUT_MS,
  );

  it(
    'fails on drift, names every drifted file, and leaves dist/ as committed',
    () => {
      const before = primeDrifted();

      const result = build(true);

      expect(result.status, result.output).toBe(1);
      for (const name of ['alpha.yaml', 'stray.txt', 'delta.yaml'])
        expect(verdict(result.output)).toContain(name);
      expect(verdict(result.output)).not.toContain('beta.yaml');
      expect(tree(distDir)).toEqual(before);
      expect(snapshotsLeft()).toEqual([]);

      // The rerun reads the committed dist/ again, so it fails again.
      expect(build(true).status).toBe(1);
      expect(tree(distDir)).toEqual(before);
    },
    3 * BUILD_TIMEOUT_MS,
  );

  it(
    'leaves dist/ absent when it was absent at checkout',
    () => {
      const result = build(true);

      expect(result.status, result.output).toBe(1);
      for (const name of SPECS) expect(verdict(result.output)).toContain(`${name}.yaml`);
      expect(tree(distDir)).toBeNull();
      expect(snapshotsLeft()).toEqual([]);
    },
    BUILD_TIMEOUT_MS,
  );

  /** Starts `--check`, waits until the build has removed the committed dist/, then signals it. */
  async function interrupted(signal: NodeJS.Signals, target: 'check' | 'group'): Promise<Run> {
    const child = spawn(process.execPath, [BUILD_BIN, '--package-dir', fixtureDir, '--check'], {
      env: env(),
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    child.stdout.on('data', (chunk: Buffer) => (output += chunk.toString()));
    child.stderr.on('data', (chunk: Buffer) => (output += chunk.toString()));
    const exited = new Promise<Run>((resolve) =>
      child.on('exit', (status, sig) => resolve({ status, signal: sig, output })),
    );
    const marker = path.join(distDir, 'stray.txt');
    const deadline = Date.now() + BUILD_TIMEOUT_MS;
    while (fs.existsSync(marker)) {
      if (Date.now() > deadline) throw new Error(`the build never cleaned dist/:\n${output}`);
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    process.kill(target === 'group' ? -child.pid! : child.pid!, signal);
    const run = await exited;
    // Give a bundle the check failed to stop the time to write over the restore.
    await new Promise((resolve) => setTimeout(resolve, 2_000));
    try {
      process.kill(-child.pid!, 'SIGKILL');
    } catch {
      // The whole group is gone, which is the outcome the fix gives.
    }
    return { ...run, output };
  }

  it(
    'restores dist/ and exits 143 on a SIGTERM to the check alone, mid-build',
    async () => {
      const before = primeDrifted();

      const run = await interrupted('SIGTERM', 'check');

      expect(run.status, run.output).toBe(143);
      expect(tree(distDir)).toEqual(before);
      expect(snapshotsLeft()).toEqual([]);
    },
    3 * BUILD_TIMEOUT_MS,
  );

  it(
    'restores dist/ and exits 129 on a SIGHUP to the check alone, mid-build',
    async () => {
      const before = primeDrifted();

      const run = await interrupted('SIGHUP', 'check');

      expect(run.status, run.output).toBe(129);
      expect(tree(distDir)).toEqual(before);
      expect(snapshotsLeft()).toEqual([]);
    },
    3 * BUILD_TIMEOUT_MS,
  );

  it(
    'restores dist/ and exits 130 on a SIGINT to the process group, mid-build',
    async () => {
      const before = primeDrifted();

      const run = await interrupted('SIGINT', 'group');

      expect(run.status, run.output).toBe(130);
      expect(tree(distDir)).toEqual(before);
      expect(snapshotsLeft()).toEqual([]);
    },
    3 * BUILD_TIMEOUT_MS,
  );

  it(
    'restores dist/ and exits 1 when the build fails partway',
    () => {
      const before = primeDrifted();

      const result = driver('fail-partway');

      expect(result.status, result.output).toBe(1);
      expect(result.output).toContain('fake bundle failed');
      expect(tree(distDir)).toEqual(before);
      expect(snapshotsLeft()).toEqual([]);
    },
    2 * BUILD_TIMEOUT_MS,
  );

  it(
    'exits 2 and says the snapshot is gone too when it is, leaving dist/ as the build wrote it',
    () => {
      primeDrifted();

      const result = driver('lose-snapshot');

      expect(result.status, result.output).toBe(2);
      expect(result.output).toMatch(
        /could not restore dist\/; dist\/ may be left as the build wrote it, partly removed or partly restored — the snapshot is gone too, so the committed copy is only in git: the snapshot \S+ is gone/,
      );
      expect(fs.existsSync(path.join(distDir, 'new.yaml'))).toBe(true);
      expect(snapshotsLeft()).toEqual([]);
    },
    2 * BUILD_TIMEOUT_MS,
  );

  it(
    'exits 2, says dist/ may be partly removed and where the full copy is, when removing dist/ fails partway',
    () => {
      const before = primeDrifted();

      const result = driver('fail-rm');

      expect(result.status, result.output).toBe(2);
      expect(result.output).toContain('partly removed');
      const [snapshot, ...more] = snapshotsLeft();
      expect(more).toEqual([]);
      const kept = path.join(tmpDir, snapshot!, 'dist-snapshot');
      expect(result.output).toContain(`the full copy is kept at ${kept}`);
      expect(tree(kept)).toEqual(before);
      expect(fs.existsSync(path.join(distDir, 'alpha.yaml'))).toBe(false);
    },
    2 * BUILD_TIMEOUT_MS,
  );

  it(
    'exits 2 and says dist/ was absent at checkout when removing the dist/ the build wrote fails',
    () => {
      const result = driver('fail-rm');

      expect(result.status, result.output).toBe(2);
      expect(result.output).toContain(
        'could not restore dist/; dist/ was absent at checkout, and is left as the build wrote it or partly removed: EACCES',
      );
      expect(Object.keys(tree(distDir) ?? {})).toEqual(['new.yaml']);
      expect(snapshotsLeft()).toEqual([]);
    },
    BUILD_TIMEOUT_MS,
  );

  it(
    'still exits 2 and says why dist/ is not restored when removing its own temp directory fails too',
    () => {
      const result = driver('fail-rm-temp-too');

      expect(result.status, result.output).toBe(2);
      expect(result.output).toContain(
        'could not restore dist/; dist/ was absent at checkout, and is left as the build wrote it or partly removed: EACCES',
      );
      expect(result.output).toMatch(/could not remove the check's temp directory \S+: EACCES/);
    },
    BUILD_TIMEOUT_MS,
  );
});
