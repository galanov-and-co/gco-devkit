/**
 * Proof that `sync:issues-scripts:check` can go red.
 *
 * The check is in `quality:local`, so a bug that makes it pass unconditionally is invisible:
 * it would report green on every stale copy forever, which is the exact failure the
 * generator exists to prevent. Every case here therefore runs the REAL script as a
 * subprocess and reads its exit code — the thing CI acts on — rather than asserting on a
 * function's return value.
 *
 * The first case is also the reason a stale copy cannot reach a merge: `devkit-ci.yml` runs
 * `pnpm -r --workspace-concurrency=1 --if-present run test`, not `quality:local`, so `sync:issues-scripts:check`
 * itself is a LOCAL gate. Asserting the checked-in copies here puts the same question
 * inside the suite CI does run.
 *
 * `--root` points the script at a throwaway copy of the two generated files, so the two
 * drift shapes can be staged without corrupting the checked-in tree:
 *
 * 1. the package gains a verb and the generator has not been re-run — staged by generating
 *    the copies from a SHORTER verb list and then checking them against the package's real
 *    one;
 * 2. a copy is hand-edited.
 */

import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, copyFile, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { scriptBlock } from '@galanov-and-co/issues';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PACKAGE_ROOT, REGIONS, syncIssuesScripts } from './sync-issues-scripts.js';

const execFileAsync = promisify(execFile);
const SCRIPT = path.join(PACKAGE_ROOT, 'scripts/sync-issues-scripts.ts');

interface Run {
  readonly exitCode: number;
  readonly output: string;
}

/** Run the real check script against `root` and report its exit code. */
async function runCheck(root: string): Promise<Run> {
  try {
    const { stdout, stderr } = await execFileAsync(
      'pnpm',
      ['exec', 'tsx', SCRIPT, '--check', '--root', root],
      { cwd: PACKAGE_ROOT },
    );
    return { exitCode: 0, output: stdout + stderr };
  } catch (error) {
    const failure = error as { code?: number; stdout?: string; stderr?: string };
    return {
      exitCode: failure.code ?? -1,
      output: `${failure.stdout ?? ''}${failure.stderr ?? ''}`,
    };
  }
}

let root: string;

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'sync-issues-scripts-'));
  for (const file of new Set(REGIONS.map((region) => region.file))) {
    await mkdir(path.join(root, path.dirname(file)), { recursive: true });
    await copyFile(path.join(PACKAGE_ROOT, file), path.join(root, file));
  }
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('sync:issues-scripts:check', () => {
  it('passes against the copies checked into this package', async () => {
    // The control. Every red below is only meaningful because this is green.
    await expect(syncIssuesScripts({ check: true })).resolves.toEqual([]);
  });

  it('exits 0 against a freshly generated copy', async () => {
    const run = await runCheck(root);

    expect(run.exitCode, run.output).toBe(0);
  }, 60_000);

  it('exits non-zero when the package has a verb the copies were generated without', async () => {
    // Generate from nine of the package's ten verbs: exactly the state a repo is in when
    // someone adds a verb to `@galanov-and-co/issues` and does not re-run the generator.
    const [dropped] = Object.keys(scriptBlock()).slice(-1);
    const shortList = Object.fromEntries(
      Object.entries(scriptBlock()).filter(([name]) => name !== dropped),
    );
    await syncIssuesScripts({ root, scripts: shortList });

    const run = await runCheck(root);

    expect(run.exitCode, 'a verb the copies do not carry left the check green').toBe(1);
    expect(run.output).toContain('templates/root/package.json.eta');
    expect(run.output).toContain('src/scaffold/update-root-package-json.ts');
  }, 60_000);

  it('exits non-zero when a generated copy is hand-edited', async () => {
    const template = path.join(root, 'templates/root/package.json.eta');
    const text = await readFile(template, 'utf-8');
    await writeFile(
      template,
      text.replace('"pnpm exec issues start"', '"pnpm exec issues begin"'),
      'utf-8',
    );

    const run = await runCheck(root);

    expect(run.exitCode, 'a hand-edited copy left the check green').toBe(1);
    expect(run.output).toContain('templates/root/package.json.eta');
  }, 60_000);

  it('refuses rather than silently writing nothing when a marker is missing', async () => {
    // A generator whose region markers have been renamed away would otherwise report every
    // copy as up to date — green, and generating nothing at all.
    const patcher = path.join(root, 'src/scaffold/update-root-package-json.ts');
    const text = await readFile(patcher, 'utf-8');
    await writeFile(patcher, text.replace('BEGIN generated: issues constants', 'gone'), 'utf-8');

    const run = await runCheck(root);

    expect(run.exitCode).toBe(1);
    expect(run.output).toContain('marker pair');
  }, 60_000);
});
