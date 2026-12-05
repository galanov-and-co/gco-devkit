import { execFileSync } from 'node:child_process';
import { chmod, mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { commitUnderIndexWriter, liveMembersOfGroup } from './index-writer.js';
import { git } from './git.js';

// Real git repos, a stand-in pre-commit hook and seeded lock holders. The rows
// order their events with marker files rather than sleeps: a seed takes the
// lock after the hook has started, and the hook does not exit until the seed
// has taken it, or until the writer has rewritten the index. Each wait is
// bounded and fails loudly. No row's outcome on the new code depends on how
// long a process takes to start. Two old-code reds lean on timing, noted at
// rows 1 and 2.

const PROBE = 'probe.txt';
const TOUCHED = 'package.json';

let root: string;
let repo: string;
let lock: string;
/** Marker files, all under `root`. */
let marks: {
  hookStarted: string;
  waitTook: string;
  took: string;
  waitRewrite: string;
  heldPastStop: string;
  released: string;
  launched: string;
  memberDone: string;
};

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

/** Wait up to 10 s, polling every 10 ms, for a condition; exit 3 naming it when it never holds. */
function waitFor(condition: string, what: string): string {
  return `i=0; until ${condition}; do i=$((i+1)); [ $i -le 1000 ] || { echo "${what}" >&2; exit 3; }; sleep 0.01; done`;
}

/**
 * The stand-in hook. It marks its start, waits for whatever the row asked it
 * to wait for, then blocks the commit with a detection, as the secret scan does.
 */
function hookScript(): string {
  return [
    '#!/bin/sh',
    `: > '${marks.hookStarted}'`,
    `if [ -e '${marks.waitTook}' ]; then ${waitFor(`[ -e '${marks.took}' ]`, 'the seed never took the lock')}; fi`,
    `if [ -e '${marks.waitRewrite}' ]; then before=$(cksum < .git/index); ${waitFor(
      '[ "$(cksum < .git/index)" != "$before" ]',
      'the writer never rewrote the index',
    )}; fi`,
    'sleep 0.2',
    'echo "leaks found: 1"',
    'exit 1',
    '',
  ].join('\n');
}

/**
 * A writer pass that starts, once, a background subshell inside the writer's
 * process group, marks `took` for the hook, and goes on as a normal pass.
 */
function groupMemberPass(member: string): string {
  return `[ -e '${marks.launched}' ] || { : > '${marks.launched}'; ( ${member} ) & : > '${marks.took}'; }; sleep 0.02`;
}

/**
 * A writer pass that launches, once, a holder outside the writer's process
 * group, so no stop of the writer reaches it. The holder waits for the hook to
 * start, takes `index.lock` and marks `took`. Then:
 *  - `hold`: it keeps the lock present, re-creating it within a millisecond
 *    whenever someone removes it. Once the writer's stop file exists it marks
 *    `held-past-stop` and holds on for 300 ms. It then marks `released` and
 *    removes the lock. It gives up after 5 s, for a caller that never stops it.
 *  - `crash`: it exits holding the lock, as a git killed mid-write does.
 */
async function holderPass(mode: 'hold' | 'crash'): Promise<string> {
  const holder = path.join(root, 'holder.cjs');
  await writeFile(
    holder,
    `const fs = require('node:fs');
const [lock, mode, stop, hookStarted, took, heldPastStop, released] = process.argv.slice(2);
const take = () => { try { fs.closeSync(fs.openSync(lock, 'wx')); } catch {} };
const started = Date.now();
const waitHook = setInterval(() => {
  if (!fs.existsSync(hookStarted)) { if (Date.now() - started > 10000) process.exit(3); return; }
  clearInterval(waitHook);
  while (!fs.existsSync(lock)) take();
  fs.writeFileSync(took, '');
  if (mode === 'crash') process.exit(0);
  const tookAt = Date.now();
  let stopSeenAt;
  const hold = setInterval(() => {
    take();
    if (stopSeenAt === undefined && stop !== '' && fs.existsSync(stop)) {
      stopSeenAt = Date.now();
      fs.writeFileSync(heldPastStop, '');
    }
    const done = stopSeenAt !== undefined ? Date.now() - stopSeenAt >= 300 : Date.now() - tookAt >= 5000;
    if (!done) return;
    clearInterval(hold);
    fs.writeFileSync(released, '');
    try { fs.unlinkSync(lock); } catch {}
  }, 1);
}, 1);
`,
  );
  const launcher = path.join(root, 'launch.cjs');
  const args = [holder, lock, mode, '$STOP', marks.hookStarted, marks.took, marks.heldPastStop, marks.released];
  await writeFile(
    launcher,
    `const { spawn } = require('node:child_process');
const args = ${JSON.stringify(args)}.map((a) => (a === '$STOP' ? process.argv[2] ?? '' : a));
spawn(process.execPath, args, { detached: true, stdio: 'ignore' }).unref();
`,
  );
  const launched = path.join(root, 'holder-launched');
  return (
    `[ -e '${launched}' ] || { : > '${launched}'; '${process.execPath}' '${launcher}' "$GCO_INDEX_WRITER_STOP"; }; ` +
    'sleep 0.02'
  );
}

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'index-writer-'));
  repo = path.join(root, 'repo');
  lock = path.join(repo, '.git', 'index.lock');
  marks = {
    hookStarted: path.join(root, 'hook-started'),
    waitTook: path.join(root, 'wait-took'),
    took: path.join(root, 'took'),
    waitRewrite: path.join(root, 'wait-rewrite'),
    heldPastStop: path.join(root, 'held-past-stop'),
    released: path.join(root, 'released'),
    launched: path.join(root, 'launched'),
    memberDone: path.join(root, 'member-done'),
  };
  const init = await git(root, ['init', '-q', '--initial-branch=main', repo]);
  if (init.exitCode !== 0) throw new Error(init.output);
  await mustGit(['config', 'user.name', 'Index Writer Test']);
  await mustGit(['config', 'user.email', 'index-writer@local.test']);
  await mustGit(['config', 'commit.gpgsign', 'false']);
  // From git 2.54 a commit starts a detached `git maintenance run --auto` whose repack writes into `.git/objects`
  // after the commit has returned, racing `afterEach`'s deletion. Off in the one repository this file commits in.
  await mustGit(['config', 'maintenance.auto', 'false']);
  await writeFile(path.join(repo, TOUCHED), '{}\n');
  await mustGit(['add', TOUCHED]);
  await mustGit(['commit', '-q', '--no-verify', '-m', 'baseline']);
  const hook = path.join(repo, '.git', 'hooks', 'pre-commit');
  await writeFile(hook, hookScript());
  await chmod(hook, 0o755);
  await writeFile(path.join(repo, PROBE), 'credential\n');
  await mustGit(['add', PROBE]);
});

afterEach(async () => {
  vi.unstubAllEnvs();
  // A seeded holder may still be writing the lock for a moment after a failed row.
  await rm(root, { recursive: true, force: true, maxRetries: 60, retryDelay: 100 });
});

describe('commitUnderIndexWriter', () => {
  it('reaches the hook when the writer would hold index.lock for as long as it runs', async () => {
    // Every pass takes the lock and keeps it until the writer is told to stop.
    // A `git` shim starts `git commit` only once the lock exists, up to 2 s.
    // So a writer that is live before the hook holds the lock at every
    // attempt's start, and a writer that waits for the hook lets the commit
    // through after the 2 s. Old-code red needs the old writer's `sh` to take
    // the lock inside those 2 s of each attempt.
    const hold =
      `if (set -C; : > .git/index.lock) 2>/dev/null; then ` +
      `while [ ! -e "$GCO_INDEX_WRITER_STOP" ]; do sleep 0.02; done; rm -f .git/index.lock; fi; sleep 0.02`;
    const bin = path.join(root, 'bin');
    await mkdir(bin);
    await writeFile(
      path.join(bin, 'git'),
      [
        '#!/bin/sh',
        'if [ "$1" = commit ]; then i=0; until [ -e .git/index.lock ] || [ $i -ge 200 ]; do i=$((i+1)); sleep 0.01; done; fi',
        'PATH="${PATH#*:}"',
        'exec git "$@"',
        '',
      ].join('\n'),
    );
    await chmod(path.join(bin, 'git'), 0o755);
    vi.stubEnv('PATH', `${bin}:${process.env['PATH'] ?? ''}`);
    const { result } = await commitUnderIndexWriter(repo, 'test: held lock', { touched: TOUCHED, iteration: hold });
    expect(result.exitCode, result.output).toBe(1);
    expect(result.output).toContain('leaks found: 1');
    expect(await exists(lock), 'index.lock was left behind').toBe(false);
  }, 30_000);

  it('leaves index.lock free for the next git command when a writer process outlives the stop', async () => {
    // The holder takes the lock inside the hook and keeps it 300 ms past the
    // writer's stop. Old-code red rests on the holder re-creating the lock
    // within the millisecond the old stop's removal leaves, before the next
    // `git` starts. The new code's pass does not depend on any timing.
    await writeFile(marks.waitTook, '');
    const iteration = await holderPass('hold');
    const { result } = await commitUnderIndexWriter(repo, 'test: outliver', { touched: TOUCHED, iteration });
    expect(result.output).toContain('leaks found: 1');
    const unstage = await git(repo, ['rm', '-q', '--cached', PROBE]);
    expect(unstage.exitCode, unstage.output).toBe(0);
    expect(await exists(marks.heldPastStop), 'the holder never saw the stop: the row tested nothing').toBe(true);
    expect(await exists(marks.released), 'the call returned before the holder released the lock').toBe(true);
  }, 30_000);

  it('fails naming index.lock when it is still held after the unlock budget, and clears it', async () => {
    // A lock nobody will ever release, as a git that crashed holding it leaves.
    await writeFile(marks.waitTook, '');
    const iteration = await holderPass('crash');
    await expect(
      commitUnderIndexWriter(repo, 'test: stale lock', { touched: TOUCHED, iteration, unlockBudgetMs: 500 }),
    ).rejects.toThrow(/\.git\/index\.lock was still held 500 ms after the index writer stopped[\s\S]*commit: exit 1/);
    expect(await exists(lock), 'the stale lock must not reach the next step').toBe(false);
    const reset = await git(repo, ['reset', '-q', '--hard', 'HEAD']);
    expect(reset.exitCode, reset.output).toBe(0);
  }, 30_000);

  it('kills a writer that ignores the stop, then still clears the lock it left, naming both', async () => {
    // The pass takes the lock, marks `took` for the hook, and never looks at the
    // stop file. It holds the lock when it is killed.
    await writeFile(marks.waitTook, '');
    const iteration = `: > .git/index.lock; : > '${marks.took}'; while :; do sleep 0.05; done`;
    await expect(
      commitUnderIndexWriter(repo, 'test: deaf writer', {
        touched: TOUCHED,
        iteration,
        stopBudgetMs: 300,
        unlockBudgetMs: 300,
      }),
    ).rejects.toThrow(
      /the index writer did not stop within 300 ms of being asked; killed it\n.*\.git\/index\.lock was still held 300 ms[\s\S]*commit: exit 1/,
    );
    expect(await exists(lock), 'the lock the killed writer held must not reach the next step').toBe(false);
  }, 30_000);

  it('waits for a writer process that outlives the leader before it clears the lock', async () => {
    // A member of the writer's group waits for the stop, then creates the lock
    // 300 ms after the writer's `sh` has exited, holds it 300 ms, removes it and
    // marks `member-done`. Returning on the leader's exit alone misses all of it.
    await writeFile(marks.waitTook, '');
    const member =
      `until [ -e "$GCO_INDEX_WRITER_STOP" ]; do sleep 0.01; done; sleep 0.3; : > .git/index.lock; ` +
      `sleep 0.3; rm -f .git/index.lock; : > '${marks.memberDone}'`;
    const { result } = await commitUnderIndexWriter(repo, 'test: group outlives leader', {
      touched: TOUCHED,
      iteration: groupMemberPass(member),
    });
    expect(result.output).toContain('leaks found: 1');
    expect(await exists(marks.memberDone), 'the call returned while a writer process was still live').toBe(true);
    const unstage = await git(repo, ['rm', '-q', '--cached', PROBE]);
    expect(unstage.exitCode, unstage.output).toBe(0);
  }, 30_000);

  it('kills a writer process that outlives the leader past the bound, naming it', async () => {
    // A member of the writer's group that never looks at the stop file.
    await writeFile(marks.waitTook, '');
    const call = commitUnderIndexWriter(repo, 'test: deaf group member', {
      touched: TOUCHED,
      iteration: groupMemberPass('while :; do sleep 0.05; done'),
      groupExitBudgetMs: 300,
    });
    const error = await call.then(
      () => undefined,
      (e: unknown) => (e instanceof Error ? e.message : String(e)),
    );
    expect(error).toMatch(/process group \d+ outlived its leader by 300 ms; killed it[\s\S]*commit: exit 1/);
    const pgid = Number(/process group (\d+)/.exec(error ?? '')?.[1]);
    // Signal 0 still reaches a zombie nothing has reaped yet; count live members as the call does.
    const ps = execFileSync('ps', ['-A', '-o', 'pgid=,stat='], { encoding: 'utf8' });
    expect(liveMembersOfGroup(ps, pgid), 'the writer process is still live').toBe(0);
  }, 30_000);

  it('fails naming index.lock when the commit could not take it before the hook', async () => {
    // The test holds the lock itself, so the commit dies before its hook.
    await writeFile(lock, '');
    const call = commitUnderIndexWriter(repo, 'test: no hook', { touched: TOUCHED, unlockBudgetMs: 300 });
    await expect(call).rejects.toThrow(
      /the pre-commit hook never started[\s\S]*index\.lock was still held 300 ms[\s\S]*index\.lock': File exists/,
    );
    expect(await exists(marks.hookStarted), 'the hook ran after all').toBe(false);
    expect(await exists(lock), 'the stale lock must not reach the next step').toBe(false);
  }, 30_000);

  it('rewrites the index while the hook runs, cycle after cycle, and leaves no lock', async () => {
    // The hook exits only once the index has changed under it (its `cksum`
    // wait, which fails the hook with exit 3 otherwise), so every cycle holds
    // at least one completed writer pass inside the hook.
    await writeFile(marks.waitRewrite, '');
    for (let cycle = 1; cycle <= 3; cycle++) {
      const { result, writerPasses } = await commitUnderIndexWriter(repo, `test: cycle ${cycle}`, {
        touched: TOUCHED,
      });
      expect(result.exitCode, result.output).toBe(1);
      expect(result.output).toContain('leaks found: 1');
      expect(writerPasses, `cycle ${cycle}: the writer made no pass during the hook`).toBeGreaterThan(0);
      expect(await exists(lock), `cycle ${cycle}: index.lock was left behind`).toBe(false);
    }
  }, 60_000);
});

describe('liveMembersOfGroup', () => {
  it('counts the group members ps lists, leaving out zombies and other groups', () => {
    const ps = ['    1 Ss', ' 4242 S', ' 4242 Z', ' 4242 R+', ' 4242 Z+', '42420 S', ''].join('\n');
    expect(liveMembersOfGroup(ps, 4242)).toBe(2);
    expect(liveMembersOfGroup(' 4242 Z\n 4242 Z+\n', 4242)).toBe(0);
  });
});
