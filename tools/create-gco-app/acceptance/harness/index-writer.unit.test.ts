import { chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { commitUnderIndexWriter } from './index-writer.js';
import { git } from './git.js';

// Real git repos, a stand-in pre-commit hook and seeded writers that take
// `.git/index.lock` at chosen moments. Every seed is deterministic: none of
// these rows depends on how the scheduler interleaves the writer and the commit.

/** Blocks every commit after half a second, as the secret scan does with a detection. */
const HOOK = '#!/bin/sh\nsleep 0.5\necho "leaks found: 1"\nexit 1\n';
const PROBE = 'probe.txt';
const TOUCHED = 'package.json';

let root: string;
let repo: string;
let lock: string;

async function mustGit(args: string[]): Promise<string> {
  const r = await git(repo, args);
  if (r.exitCode !== 0) throw new Error(`git ${args.join(' ')} failed:\n${r.output}`);
  return r.stdout;
}

async function exists(file: string): Promise<boolean> {
  return stat(file).then(
    () => true,
    () => false,
  );
}

/**
 * A process outside the writer's process group, so no stop of the writer
 * reaches it: after `delayMs` it creates `index.lock` and keeps it present
 * (re-creating it whenever someone removes it) for `holdMs`, then removes it.
 * A negative `holdMs` creates it once and exits, as a crashed git does.
 */
async function outliverIteration(delayMs: number, holdMs: number): Promise<string> {
  const holder = path.join(root, 'holder.cjs');
  await writeFile(
    holder,
    [
      "const fs = require('node:fs');",
      'const [lock, delay, hold] = process.argv.slice(2).map((v, i) => (i === 0 ? v : Number(v)));',
      'const take = () => { try { fs.closeSync(fs.openSync(lock, "wx")); } catch {} };',
      'setTimeout(() => {',
      '  if (hold < 0) { take(); return; }',
      '  const end = Date.now() + hold;',
      '  const t = setInterval(() => {',
      '    if (Date.now() < end) { take(); return; }',
      '    clearInterval(t);',
      '    try { fs.unlinkSync(lock); } catch {}',
      '  }, 1);',
      '}, delay);',
    ].join('\n'),
  );
  const launcher = path.join(root, 'launch.cjs');
  await writeFile(
    launcher,
    [
      "const { spawn } = require('node:child_process');",
      `spawn(process.execPath, [${JSON.stringify(holder)}, ${JSON.stringify(lock)}, '${delayMs}', '${holdMs}'], { detached: true, stdio: 'ignore' }).unref();`,
    ].join('\n'),
  );
  const marker = path.join(root, 'outliver-started');
  return `[ -e '${marker}' ] || { : > '${marker}'; '${process.execPath}' '${launcher}'; }; sleep 0.02`;
}

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'index-writer-'));
  repo = path.join(root, 'repo');
  lock = path.join(repo, '.git', 'index.lock');
  const init = await git(root, ['init', '-q', '--initial-branch=main', repo]);
  if (init.exitCode !== 0) throw new Error(init.output);
  await mustGit(['config', 'user.name', 'Index Writer Test']);
  await mustGit(['config', 'user.email', 'index-writer@local.test']);
  await mustGit(['config', 'commit.gpgsign', 'false']);
  await writeFile(path.join(repo, TOUCHED), '{}\n');
  await mustGit(['add', TOUCHED]);
  await mustGit(['commit', '-q', '--no-verify', '-m', 'baseline']);
  const hook = path.join(repo, '.git', 'hooks', 'pre-commit');
  await writeFile(hook, HOOK);
  await chmod(hook, 0o755);
  await writeFile(path.join(repo, PROBE), 'credential\n');
  await mustGit(['add', PROBE]);
});

afterEach(async () => {
  // A seeded holder may still be writing the lock for a moment after a failed row.
  await rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
});

describe('commitUnderIndexWriter', () => {
  it('reaches the hook when the writer would hold index.lock for as long as it runs', async () => {
    // Every iteration takes the lock and keeps it until the writer is told to
    // stop. A `git` shim holds `git commit` back 200 ms before it starts, so a
    // writer that is live before the hook has the lock first, every attempt.
    const hold =
      `if (set -C; : > .git/index.lock) 2>/dev/null; then ` +
      `while [ ! -e "$GCO_INDEX_WRITER_STOP" ]; do sleep 0.02; done; rm -f .git/index.lock; fi; sleep 0.02`;
    const bin = path.join(root, 'bin');
    await mkdir(bin);
    await writeFile(
      path.join(bin, 'git'),
      '#!/bin/sh\n[ "$1" = commit ] && sleep 0.2\nPATH="${PATH#*:}"\nexec git "$@"\n',
    );
    await chmod(path.join(bin, 'git'), 0o755);
    const pathBefore = process.env['PATH'];
    process.env['PATH'] = `${bin}:${pathBefore ?? ''}`;
    try {
      const { result } = await commitUnderIndexWriter(repo, 'test: held lock', { touched: TOUCHED, iteration: hold });
      expect(result.exitCode, result.output).toBe(1);
      expect(result.output).toContain('leaks found: 1');
    } finally {
      process.env['PATH'] = pathBefore;
    }
    expect(await exists(lock), 'index.lock was left behind').toBe(false);
  }, 30_000);

  it('leaves index.lock free for the next git command when a writer process outlives the stop', async () => {
    // Takes the lock 300 ms into the writer's life, inside the hook, and keeps
    // it for 1.5 s, well past the commit's end.
    const iteration = await outliverIteration(300, 1500);
    const { result } = await commitUnderIndexWriter(repo, 'test: outliver', { touched: TOUCHED, iteration });
    expect(result.output).toContain('leaks found: 1');
    const unstage = await git(repo, ['rm', '-q', '--cached', PROBE]);
    expect(unstage.exitCode, unstage.output).toBe(0);
  }, 30_000);

  it('fails naming index.lock when it is still held after the unlock budget, and clears it', async () => {
    // A lock nobody will ever release, as a git that crashed holding it leaves.
    const iteration = await outliverIteration(0, -1);
    await expect(
      commitUnderIndexWriter(repo, 'test: stale lock', { touched: TOUCHED, iteration, unlockBudgetMs: 500 }),
    ).rejects.toThrow(/\.git\/index\.lock was still held 500 ms after the index writer stopped/);
    expect(await exists(lock), 'the stale lock must not reach the next step').toBe(false);
    const reset = await git(repo, ['reset', '-q', '--hard', 'HEAD']);
    expect(reset.exitCode, reset.output).toBe(0);
  }, 30_000);

  it('fails naming index.lock when the commit could not take it before the hook', async () => {
    // The test holds the lock itself, so the commit dies before its hook.
    await writeFile(lock, '');
    const call = commitUnderIndexWriter(repo, 'test: no hook', { touched: TOUCHED, unlockBudgetMs: 300 });
    await expect(call).rejects.toThrow(
      /the pre-commit hook never started[\s\S]*index\.lock': File exists[\s\S]*index\.lock was still held 300 ms/,
    );
    expect(await exists(lock), 'the stale lock must not reach the next step').toBe(false);
  }, 30_000);

  it('rewrites the index while the hook runs, cycle after cycle, and leaves no lock', async () => {
    for (let cycle = 1; cycle <= 3; cycle++) {
      const indexBefore = (await stat(path.join(repo, '.git', 'index'))).ino;
      const { result, writerPasses } = await commitUnderIndexWriter(repo, `test: cycle ${cycle}`, {
        touched: TOUCHED,
      });
      expect(result.exitCode, result.output).toBe(1);
      expect(result.output).toContain('leaks found: 1');
      expect(writerPasses, `cycle ${cycle}: the writer never ran during the hook`).toBeGreaterThan(0);
      // `git status` renames a fresh index in; the inode shows the rewrite landed.
      expect((await stat(path.join(repo, '.git', 'index'))).ino).not.toBe(indexBefore);
      expect(await exists(lock), `cycle ${cycle}: index.lock was left behind`).toBe(false);
    }
    expect(await readFile(path.join(repo, PROBE), 'utf8')).toBe('credential\n');
  }, 60_000);
});
