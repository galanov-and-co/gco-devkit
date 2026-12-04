/**
 * The template Worker's `openapi:codegen:check` leaves the tree as it found it (gco-devkit#1044).
 *
 * WHAT. `scripts/generate-check.mjs` snapshots `src/generated/orval/` and `src/generated/clients/`, runs
 * `pnpm run openapi:codegen` in place and compares. It used to exit 1 on drift with the regenerated files left in the
 * tree, so the rerun compared codegen's output with itself and read green with nothing committed. Every outcome is
 * driven here: no drift; a file changed, added and removed; a generated directory codegen creates; codegen failing
 * partway; an interrupt. Each one asserts the exit code, and every one asserts the tree is byte-identical afterwards.
 *
 * HOW. The template's script is executed as it ships, in a fixture package, with a `pnpm` stand-in on PATH that
 * `exec`s a fixture codegen for `run openapi:codegen`. The real codegen's drift is the run row in `run-worker-checks`.
 *
 * WHY `.unit.test.ts`. It reads `DEVKIT_ROOT` and scaffolds nothing, so the default config runs it on every PR. It
 * cannot live in the template tree: the generated Worker collects `**\/*.unit.test.ts` into the Workers pool.
 */

import { execFile, spawn } from 'node:child_process';
import {
  chmod,
  copyFile,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  readlink,
  rm,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { DEVKIT_ROOT } from '../harness/devkit-root.js';

const execFileAsync = promisify(execFile);

const SCRIPT = path.join(
  DEVKIT_ROOT,
  'tools/create-gco-app/templates/components/worker/http/scripts/generate-check.mjs',
);

// The stand-in `exec`s the fixture codegen, so the check's child IS the codegen. That covers the check's own half:
// catching the signal, forwarding it to codegen's process group, waiting for that group to empty, then restoring. The
// nested cases below add the level pnpm 11.1.2 has: a codegen with no signal handling that spawns a writer with none
// either, as orval-codegen.mjs spawns `pnpm exec orval`. The real pnpm is not run; pnpm 11.27.1 and later put the
// script in a further group of their own and relay only SIGINT and SIGTERM to it, so the check forwards a SIGHUP as
// SIGTERM, and a test asserts which signal arrives.
const PNPM_STAND_IN = String.raw`#!/bin/bash
if [[ "$*" == "run openapi:codegen" ]]; then exec "$NODE" "$CODEGEN"; fi
echo "pnpm stand-in: unexpected arguments: $*" >&2
exit 97
`;

let scratch: string;
let bin: string;
/**
 * A preload that makes the check see `process.platform === 'win32'`, so the path it takes where process groups do not
 * exist (no `detached`, no group to signal) runs here without Windows.
 */
let asWindows: string;
/** Codegen pids a test left alive: the defect lets the codegen outlive an interrupted check. */
const strays: number[] = [];

beforeAll(async () => {
  scratch = await mkdtemp(path.join(tmpdir(), 'gco-worker-generate-check-'));
  bin = path.join(scratch, 'bin');
  await mkdir(bin);
  await writeFile(path.join(bin, 'pnpm'), PNPM_STAND_IN, 'utf8');
  await chmod(path.join(bin, 'pnpm'), 0o755);
  asWindows = path.join(scratch, 'as-windows.mjs');
  await writeFile(
    asWindows,
    "Object.defineProperty(process, 'platform', { value: 'win32' });\n",
    'utf8',
  );
});

afterEach(() => {
  for (const pid of strays.splice(0)) {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      // Already gone, which is the outcome the fix gives.
    }
  }
});

afterAll(async () => {
  await rm(scratch, { recursive: true, force: true });
});

/** The committed generated tree every fixture package starts from, keyed by path under the package. */
const COMMITTED: Readonly<Record<string, string>> = {
  'src/generated/orval/edge.zod.ts': 'export const zod = 1;\n',
  'src/generated/orval/edge.types.ts': 'export type Types = 1;\n',
  'src/generated/orval/edge.strict.gen.ts': 'export const strict = 1;\n',
  'src/generated/orval/manifest.json': '{ "spec": "edge" }\n',
  'src/generated/clients/backend-api/client.ts': 'export const client = 1;\n',
  'src/index.ts': 'export {};\n',
};

interface Fixture {
  readonly pkg: string;
  readonly marker: string;
}

/**
 * A fresh package holding the shipped script and `files`, and `codegen` as the fixture `openapi:codegen`. The codegen
 * body runs with `fs` (node:fs/promises) and `marker` in scope, its cwd the package root, as the real one has.
 */
async function fixture(
  codegen: string,
  files: Readonly<Record<string, string>> = COMMITTED,
): Promise<Fixture> {
  const root = await mkdtemp(path.join(scratch, 'case-'));
  const pkg = path.join(root, 'worker');
  await mkdir(path.join(pkg, 'scripts'), { recursive: true });
  await copyFile(SCRIPT, path.join(pkg, 'scripts/generate-check.mjs'));
  await writeFile(path.join(pkg, 'package.json'), '{ "type": "module" }\n', 'utf8');
  for (const [file, content] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(pkg, file)), { recursive: true });
    await writeFile(path.join(pkg, file), content, 'utf8');
  }
  const marker = path.join(root, 'codegen-started');
  await writeFile(
    path.join(root, 'codegen.mjs'),
    `import fs from 'node:fs/promises';\nconst marker = ${JSON.stringify(marker)};\n${codegen}\n`,
    'utf8',
  );
  return { pkg, marker };
}

function env(pkg: string): NodeJS.ProcessEnv {
  return {
    PATH: `${bin}:${process.env['PATH'] ?? ''}`,
    NODE: process.execPath,
    CODEGEN: path.join(path.dirname(pkg), 'codegen.mjs'),
  };
}

/** Every entry under `dir`, with each file's bytes and mode, each directory and each link: the tree, byte for byte. */
async function tree(dir: string, base = dir): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    const key = path.relative(base, full);
    const stat = await lstat(full);
    if (entry.isDirectory()) {
      out[`${key}/`] = `dir ${stat.mode.toString(8)}`;
      Object.assign(out, await tree(full, base));
    } else if (entry.isSymbolicLink()) {
      out[key] = `link ${await readlink(full)}`;
    } else {
      out[key] = `file ${stat.mode.toString(8)} ${(await readFile(full)).toString('base64')}`;
    }
  }
  return out;
}

interface Run {
  readonly code: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly output: string;
  /** For an interrupted run, how long the check took to exit after the signal. */
  readonly afterSignalMs?: number;
}

/** `node scripts/generate-check.mjs` in the fixture package. */
async function check(pkg: string): Promise<Run> {
  try {
    const { stdout, stderr } = await execFileAsync(
      process.execPath,
      ['scripts/generate-check.mjs'],
      {
        cwd: pkg,
        env: env(pkg),
      },
    );
    return { code: 0, signal: null, output: stdout + stderr };
  } catch (error) {
    const failure = error as {
      code?: number;
      signal?: NodeJS.Signals;
      stdout?: string;
      stderr?: string;
    };
    return {
      code: typeof failure.code === 'number' ? failure.code : null,
      signal: failure.signal ?? null,
      output: (failure.stdout ?? '') + (failure.stderr ?? ''),
    };
  }
}

/** Starts the check, waits for the codegen to report it is running, then sends `signal` as `target` says. */
async function interrupted(
  fx: Fixture,
  {
    signal,
    target,
    nodeArgs = [],
  }: { signal: NodeJS.Signals; target: 'check' | 'group'; nodeArgs?: string[] },
): Promise<Run> {
  const child = spawn(process.execPath, [...nodeArgs, 'scripts/generate-check.mjs'], {
    cwd: fx.pkg,
    env: env(fx.pkg),
    detached: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', (chunk: Buffer) => (output += chunk.toString()));
  child.stderr.on('data', (chunk: Buffer) => (output += chunk.toString()));
  const exited = new Promise<Run>((resolve) =>
    child.on('exit', (code, sig) => resolve({ code, signal: sig, output })),
  );
  const deadline = Date.now() + 20_000;
  let codegenPid: number | undefined;
  while (codegenPid === undefined) {
    if (Date.now() > deadline) throw new Error(`the fixture codegen never started:\n${output}`);
    try {
      codegenPid = Number(await readFile(fx.marker, 'utf8'));
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  }
  strays.push(codegenPid);
  const sent = Date.now();
  process.kill(target === 'group' ? -child.pid! : child.pid!, signal);
  const run = await exited;
  const afterSignalMs = Date.now() - sent;
  // Give a codegen the check failed to stop the time to write over the restore.
  await new Promise((resolve) => setTimeout(resolve, 300));
  return { ...run, output, afterSignalMs };
}

/**
 * The fixture codegen sleeps 3s before its last write. A check that waited it out instead of stopping it would still
 * restore a byte-identical tree, so the exit has to come well inside that sleep: the signal reached the codegen.
 */
const STOPPED_THE_CODEGEN_MS = 2_000;

describe('worker generate-check', () => {
  it('passes on no drift and leaves the tree as it was', async () => {
    const fx = await fixture(`
      for (const [file, content] of Object.entries(${JSON.stringify(COMMITTED)})) {
        if (file.startsWith('src/generated/')) await fs.writeFile(file, content);
      }
    `);
    const before = await tree(fx.pkg);

    const run = await check(fx.pkg);

    expect(run.output).toContain('generated Workers OpenAPI artifacts are up to date');
    expect(run.code).toBe(0);
    expect(await tree(fx.pkg)).toEqual(before);
  });

  it('fails on drift, names every changed, added and removed file, and restores the tree', async () => {
    const fx = await fixture(`
      await fs.writeFile('src/generated/orval/edge.zod.ts', 'export const zod = 2;\\n');
      await fs.writeFile('src/generated/orval/manifest.json', '{ "spec": "edge", "v": 2 }\\n');
      await fs.writeFile('src/generated/orval/edge.extra.ts', 'export const extra = 1;\\n');
      await fs.mkdir('src/generated/clients/billing-api/payments', { recursive: true });
      await fs.writeFile('src/generated/clients/billing-api/payments/payments.ts', 'export {};\\n');
      await fs.rm('src/generated/orval/edge.types.ts');
      await fs.rm('src/generated/clients/backend-api', { recursive: true });
    `);
    const before = await tree(fx.pkg);

    const first = await check(fx.pkg);

    expect(first.code).toBe(1);
    for (const name of [
      'orval/edge.zod.ts',
      'orval/manifest.json',
      'orval/edge.extra.ts',
      'orval/edge.types.ts',
      'clients/billing-api/payments/payments.ts',
      'clients/backend-api/client.ts',
    ]) {
      expect(first.output).toContain(name);
    }
    expect(first.output).not.toContain('orval/edge.strict.gen.ts');
    expect(await tree(fx.pkg)).toEqual(before);

    // The report's cell: the rerun reads the committed tree again, so it fails again.
    const second = await check(fx.pkg);
    expect(second.code).toBe(1);
    expect(await tree(fx.pkg)).toEqual(before);
  });

  it('removes a generated directory that was absent before the run', async () => {
    const committed = Object.fromEntries(
      Object.entries(COMMITTED).filter(([file]) => !file.startsWith('src/generated/')),
    );
    const fx = await fixture(
      `
      await fs.mkdir('src/generated/orval', { recursive: true });
      await fs.writeFile('src/generated/orval/edge.zod.ts', 'export const zod = 1;\\n');
      await fs.mkdir('src/generated/clients/backend-api/empty', { recursive: true });
    `,
      committed,
    );
    const before = await tree(fx.pkg);

    const run = await check(fx.pkg);

    expect(run.code).toBe(1);
    expect(run.output).toContain('orval/edge.zod.ts');
    expect(await tree(fx.pkg)).toEqual(before);
  });

  it('restores the tree and exits non-zero when codegen fails partway', async () => {
    const fx = await fixture(`
      await fs.writeFile('src/generated/orval/edge.zod.ts', 'export const zod = "half-written');
      await fs.mkdir('src/generated/orval/nested', { recursive: true });
      await fs.writeFile('src/generated/orval/nested/partial.ts', 'export {};\\n');
      await fs.writeFile(marker, String(process.pid));
      process.exit(3);
    `);
    const before = await tree(fx.pkg);

    const run = await check(fx.pkg);

    // The codegen got as far as its writes: the restore below has something to undo.
    expect(await readFile(fx.marker, 'utf8')).not.toBe('');
    expect(run.code).not.toBe(0);
    expect(run.code).not.toBeNull();
    expect(run.output).toContain('openapi:codegen');
    expect(await tree(fx.pkg)).toEqual(before);
  });

  const SLOW_CODEGEN = `
    await fs.writeFile('src/generated/orval/edge.zod.ts', 'export const zod = 2;\\n');
    await fs.writeFile('src/generated/orval/edge.new.ts', 'export {};\\n');
    await fs.writeFile(marker, String(process.pid));
    await new Promise((resolve) => setTimeout(resolve, 3_000));
    await fs.writeFile('src/generated/orval/edge.late.ts', 'export {};\\n');
  `;

  it('restores the tree and exits 130 on a SIGINT sent to the check alone', async () => {
    const fx = await fixture(SLOW_CODEGEN);
    const before = await tree(fx.pkg);

    const run = await interrupted(fx, { signal: 'SIGINT', target: 'check' });

    expect(run.code).toBe(130);
    expect(run.afterSignalMs).toBeLessThan(STOPPED_THE_CODEGEN_MS);
    expect(await tree(fx.pkg)).toEqual(before);
  });

  it('restores the tree and exits 130 on a SIGINT to the process group, as a terminal sends it', async () => {
    const fx = await fixture(SLOW_CODEGEN);
    const before = await tree(fx.pkg);

    const run = await interrupted(fx, { signal: 'SIGINT', target: 'group' });

    expect(run.code).toBe(130);
    expect(run.afterSignalMs).toBeLessThan(STOPPED_THE_CODEGEN_MS);
    expect(await tree(fx.pkg)).toEqual(before);
  });

  it('restores the tree and exits 129 on a SIGHUP the check itself receives', async () => {
    const fx = await fixture(SLOW_CODEGEN);
    const before = await tree(fx.pkg);

    const run = await interrupted(fx, { signal: 'SIGHUP', target: 'check' });

    expect(run.code).toBe(129);
    expect(run.afterSignalMs).toBeLessThan(STOPPED_THE_CODEGEN_MS);
    expect(await tree(fx.pkg)).toEqual(before);
  });

  it('forwards a SIGHUP to its pnpm run as SIGTERM, the signal pnpm relays to the script', async () => {
    const fx = await fixture(`
      for (const name of ['SIGHUP', 'SIGTERM']) {
        process.on(name, async () => {
          await fs.writeFile(marker + '.received', name);
          process.exit(1);
        });
      }
      await fs.writeFile('src/generated/orval/edge.zod.ts', 'export const zod = 2;\\n');
      await fs.writeFile(marker, String(process.pid));
      await new Promise((resolve) => setTimeout(resolve, 3_000));
    `);
    const before = await tree(fx.pkg);

    const run = await interrupted(fx, { signal: 'SIGHUP', target: 'check' });

    expect(run.code).toBe(129);
    expect(await readFile(`${fx.marker}.received`, 'utf8')).toBe('SIGTERM');
    expect(await tree(fx.pkg)).toEqual(before);
  });

  /**
   * Codegen two levels down, as pnpm 11.1.2 runs it: the check's child (the stand-in, exec'd into this wrapper) has no
   * signal handling and spawns a writer that has none either, as orval-codegen.mjs spawns `pnpm exec orval`. A signal
   * forwarded to the child alone kills the wrapper and leaves the writer to write after the restore.
   */
  const NESTED_CODEGEN = `
    const { spawn } = await import('node:child_process');
    console.log('nested codegen started');
    const writer = [
      "const fs = require('node:fs');",
      "fs.writeFileSync('src/generated/orval/edge.zod.ts', 'export const zod = 2;\\\\n');",
      'fs.writeFileSync(process.argv[1], String(process.pid));',
      "setTimeout(() => fs.writeFileSync('src/generated/orval/edge.late.ts', 'late\\\\n'), WRITE_LATE_MS);",
    ].join(' ');
    const child = spawn(process.execPath, ['-e', writer, marker], { stdio: 'inherit' });
    FAIL_PARTWAY;
    await new Promise((resolve) => child.on('exit', resolve));
  `;
  /** When the nested writer makes its late write, counted from its start. */
  const WRITE_LATE_MS = 2_000;

  function nested({ failPartway }: { failPartway: boolean }): string {
    return NESTED_CODEGEN.replace('WRITE_LATE_MS', String(WRITE_LATE_MS)).replace(
      'FAIL_PARTWAY',
      failPartway
        ? 'while (!(await fs.stat(marker).then(() => true, () => false))) await new Promise((resolve) => setTimeout(resolve, 10)); process.exit(3)'
        : '',
    );
  }

  /** Long enough after the check exits for a writer it failed to stop to have made its late write. */
  const AFTER_THE_LATE_WRITE_MS = WRITE_LATE_MS + 1_000;

  it.each([
    { signal: 'SIGHUP' as const, code: 129 },
    { signal: 'SIGINT' as const, code: 130 },
    { signal: 'SIGTERM' as const, code: 143 },
  ])(
    'stops a codegen grandchild with no signal handling on a $signal, and the tree stays restored',
    async ({ signal, code }) => {
      const fx = await fixture(nested({ failPartway: false }));
      const before = await tree(fx.pkg);

      const run = await interrupted(fx, { signal, target: 'check' });
      await new Promise((resolve) => setTimeout(resolve, AFTER_THE_LATE_WRITE_MS));

      expect(run.code, run.output).toBe(code);
      expect(run.output).toContain('nested codegen started');
      expect(await tree(fx.pkg)).toEqual(before);
    },
    15_000,
  );

  it('waits for a codegen grandchild left running when codegen fails partway, and the tree stays restored', async () => {
    const fx = await fixture(nested({ failPartway: true }));
    const before = await tree(fx.pkg);

    const run = await check(fx.pkg);
    strays.push(Number(await readFile(fx.marker, 'utf8')));
    await new Promise((resolve) => setTimeout(resolve, AFTER_THE_LATE_WRITE_MS));

    expect(run.code, run.output).toBe(1);
    expect(run.output).toContain('nested codegen started');
    expect(await tree(fx.pkg)).toEqual(before);
  }, 15_000);

  it('forwards a signal to codegen itself where there are no process groups, as on Windows', async () => {
    const fx = await fixture(SLOW_CODEGEN);
    const before = await tree(fx.pkg);

    const run = await interrupted(fx, {
      signal: 'SIGTERM',
      target: 'check',
      nodeArgs: ['--import', pathToFileURL(asWindows).href],
    });

    expect(run.code, run.output).toBe(143);
    expect(run.afterSignalMs).toBeLessThan(STOPPED_THE_CODEGEN_MS);
    expect(await tree(fx.pkg)).toEqual(before);
  });

  it('restores the tree and exits 143 on a SIGTERM', async () => {
    const fx = await fixture(SLOW_CODEGEN);
    const before = await tree(fx.pkg);

    const run = await interrupted(fx, { signal: 'SIGTERM', target: 'check' });

    expect(run.code).toBe(143);
    expect(run.afterSignalMs).toBeLessThan(STOPPED_THE_CODEGEN_MS);
    expect(await tree(fx.pkg)).toEqual(before);
  });
});
