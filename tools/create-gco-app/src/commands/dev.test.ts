/**
 * CLI-level cover for `dev use-local-deps` (gco-devkit#483).
 *
 * `useLocalDeps` refuses to CREATE a `pnpm-workspace.yaml` at a consumer root
 * that was found only by climbing to the highest ancestor `package.json` — a
 * directory nothing nominated as a gco project, which on a developer's machine
 * can be the home directory. That refusal depends on the command passing
 * `consumerRootSource` through, and a unit test of `useLocalDeps` cannot see
 * that wiring: deleting the one line in `dev.ts` leaves every unit test green.
 * This drives the real CLI instead, so the wiring itself is under test.
 */

import { execFile } from 'node:child_process';
import { mkdir, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const ENTRYPOINT = path.join(import.meta.dirname, '..', 'index.ts');
const TSX_BIN = path.join(import.meta.dirname, '..', '..', 'node_modules', '.bin', 'tsx');
/** This checkout — a real devkit root, so the run reaches the refusal itself. */
const DEVKIT_ROOT = path.join(import.meta.dirname, '..', '..', '..', '..');

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

interface CliResult {
  stdout: string;
  stderr: string;
  exitCode: number;
}

async function runCli(args: string[], cwd: string): Promise<CliResult> {
  return new Promise((resolve) => {
    execFile(
      TSX_BIN,
      [ENTRYPOINT, ...args],
      { cwd, timeout: 60_000 },
      (error, stdout, stderr) => {
        const code = (error as { code?: unknown } | null)?.code;
        resolve({
          stdout,
          stderr,
          exitCode: typeof code === 'number' ? code : error != null ? 1 : 0,
        });
      },
    );
  });
}

async function exists(filePath: string): Promise<boolean> {
  try {
    await stat(filePath);
    return true;
  } catch {
    return false;
  }
}

async function createTempDir(): Promise<string> {
  const dir = path.join(
    tmpdir(),
    `create-gco-app-dev-cli-${Date.now()}-${Math.random().toString(36).slice(2)}`,
  );
  await mkdir(dir, { recursive: true });
  tempDirs.push(dir);
  return dir;
}

describe('dev use-local-deps — CLI', () => {
  it('refuses at a consumer root found only by the package.json fallback', async () => {
    // Both `package.json` files live INSIDE the temp tree, so the ancestor the
    // fallback settles on is one this test created. Nothing here depends on
    // whether the machine running it happens to have a `package.json` in a
    // parent directory — CI does not.
    const root = await createTempDir();
    const ancestor = path.join(root, 'ancestor');
    const nested = path.join(ancestor, 'nested');
    await mkdir(nested, { recursive: true });
    await writeFile(
      path.join(ancestor, 'package.json'),
      '{\n  "name": "ancestor"\n}\n',
      'utf-8',
    );
    await writeFile(
      path.join(nested, 'package.json'),
      '{\n  "name": "nested"\n}\n',
      'utf-8',
    );

    // The child resolves its cwd, and on macOS `$TMPDIR` is reached through a
    // symlink (`/var` → `/private/var`), so the path the refusal names is the
    // REAL one. Asserting the unresolved path would fail on macOS alone.
    const realAncestor = await realpath(ancestor);

    const result = await runCli(
      ['dev', 'use-local-deps', '--devkit-path', DEVKIT_ROOT],
      nested,
    );

    expect(result.exitCode).toBe(1);
    expect(result.stderr).toBe(
      `${realAncestor} has no pnpm-workspace.yaml, and it was found by climbing to ` +
        'the highest package.json rather than by a .gco.spec.json.\n' +
        'Creating one there would declare that directory a pnpm workspace root.\n' +
        'Run this from inside a generated gco project, or create ' +
        'pnpm-workspace.yaml yourself first.\n',
    );
    // The point of the refusal: the file it would have created is not there.
    expect(await exists(path.join(ancestor, 'pnpm-workspace.yaml'))).toBe(false);
    expect(await exists(path.join(nested, 'pnpm-workspace.yaml'))).toBe(false);
  });

  const worker = { name: 'api', type: 'worker', path: 'edge/workers/api', databases: ['main'] };
  const identity = { name: 'r', org: 'o', domain: 'r.dev' };

  it.each([
    ['a manifest that only names the repository', '{"name":"r"}'],
    ['empty component and database lists', '{"name":"r","components":[],"databases":[]}'],
  ])('runs at a root with %s', async (_label, spec) => {
    const root = await createTempDir();
    await writeFile(path.join(root, '.gco.spec.json'), spec, 'utf-8');
    await writeFile(path.join(root, 'package.json'), '{"name":"r"}', 'utf-8');
    await writeFile(path.join(root, 'pnpm-workspace.yaml'), 'packages: []\n', 'utf-8');

    const result = await runCli(['dev', 'use-local-deps', '--devkit-path', DEVKIT_ROOT, '--dry-run'], root);

    expect(result.stderr).toBe('');
    expect(result.exitCode).toBe(0);
  });

  it.each([true, false])('names the UI library it links only when its checkout is beside the project (%s)', async (present) => {
    const parent = await realpath(await createTempDir());
    const root = path.join(parent, 'project');
    await mkdir(root);
    await writeFile(path.join(root, '.gco.spec.json'), '{"name":"r"}', 'utf-8');
    await writeFile(path.join(root, 'package.json'), '{"name":"r"}', 'utf-8');
    await writeFile(path.join(root, 'pnpm-workspace.yaml'), 'packages: []\n', 'utf-8');
    const library = path.join(parent, 'gco-ui-library', 'packages', 'ui-library');
    if (present) {
      await mkdir(library, { recursive: true });
      await writeFile(path.join(library, 'package.json'), '{"name":"@galanov-and-co/gco-ui-library"}', 'utf-8');
    }

    const result = await runCli(['dev', 'use-local-deps', '--devkit-path', DEVKIT_ROOT, '--dry-run'], root);

    expect(result.exitCode).toBe(0);
    const [linked, ...rest] = result.stdout.trimEnd().split('\n');
    expect(linked).toMatch(/^Would link \d+ @galanov-and-co\/\* packages to /);
    expect(rest).toEqual([
      ...(present ? [`Would link @galanov-and-co/gco-ui-library to ${library}.`] : []),
      'Run `pnpm install` to materialize the symlinks.',
    ]);
  });

  it.each([
    ['components only', JSON.stringify({ ...identity, components: [worker] }), 'binds through "databases"'],
    ['databases only', JSON.stringify({ ...identity, databases: [{ type: 'd1', name: 'main', path: 'gone', schemas: [] }] }), 'records path "gone"'],
    ['components and no org', JSON.stringify({ name: 'r', components: [worker] }), '"org" is required'],
    ['invalid JSON', '{"name":', 'is not valid JSON'],
    ['a list', '[]', 'must hold a JSON object'],
    ['null', 'null', 'must hold a JSON object'],
  ])('refuses a root whose manifest holds %s', async (_label, spec, named) => {
    const root = await createTempDir();
    await writeFile(path.join(root, '.gco.spec.json'), spec, 'utf-8');
    await writeFile(path.join(root, 'package.json'), '{"name":"r"}', 'utf-8');
    await writeFile(path.join(root, 'pnpm-workspace.yaml'), 'packages: []\n', 'utf-8');

    const result = await runCli(['dev', 'use-local-deps', '--devkit-path', DEVKIT_ROOT, '--dry-run'], root);

    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain(named);
  });
});
