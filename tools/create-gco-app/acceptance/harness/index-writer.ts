/**
 * A `git commit` raced by a background process that keeps rewriting the index,
 * for run-lefthook's secret-scan Leg E.
 *
 * The writer (`touch` a tracked file, `git status`) renames a fresh
 * `.git/index` in over and over, as an editor or a file watcher does. What it
 * races is the pre-commit hook: a plain `git commit` takes `index.lock`,
 * refreshes the index and releases the lock before it runs the hook, and the
 * scan reads the index while the writer keeps replacing it.
 *
 * So the writer goes live when git starts the pre-commit hook, read from the
 * commit's trace2 `child_start` event, and not before. Live any earlier, it can
 * only take the lock the commit needs, and that attempt never reaches the hook.
 * Waiting for the hook makes the commit's own lock uncontended by construction.
 *
 * The writer stops on request between passes, so no `git status` of its own is
 * in flight once it has exited and none dies holding the lock. After that, any
 * `index.lock` still present belongs to something else; the call waits a
 * bounded time for it to go, then removes it and fails, naming it.
 */

import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { killProcessGroup, runCommand, trackProcessGroup, untrackProcessGroup } from './exec.js';
import type { CommandResult } from './exec.js';

/** The writer's environment names the file whose existence tells it to stop. */
export const INDEX_WRITER_STOP_ENV = 'GCO_INDEX_WRITER_STOP';

/**
 * How long a lock may outlast the writer before the call fails. A `git status`
 * holds it for milliseconds; the writer's own passes are over by then.
 */
const UNLOCK_BUDGET_MS = 10_000;

/** How long a stop request may take: one pass of the writer, on a loaded runner. */
const STOP_BUDGET_MS = 60_000;

/** The trace2 event git writes as it starts the pre-commit hook. */
const PRE_COMMIT_STARTED = /"event":"child_start".*"hook_name":"pre-commit"/;

export interface IndexWriterOptions {
  /** A tracked file the writer touches before each `git status`, so every status rewrites the index. */
  readonly touched: string;
  /** Replaces the writer's pass. Unit tests only; it must return once `$GCO_INDEX_WRITER_STOP` exists. */
  readonly iteration?: string;
  /** The commit's own timeout. */
  readonly timeout?: number;
  /** Overrides {@link UNLOCK_BUDGET_MS}. Unit tests only. */
  readonly unlockBudgetMs?: number;
}

export interface IndexWriterCommit {
  /** The commit, which reached the pre-commit hook. */
  readonly result: CommandResult;
  /** Passes the writer completed between the hook's start and the commit's exit. */
  readonly writerPasses: number;
}

/**
 * `git commit -m message` with the writer live from the start of the
 * pre-commit hook until the commit exits.
 *
 * Throws when the hook never started (the commit failed before it, so the
 * attempt tested nothing), when the writer does not stop, and when
 * `index.lock` outlasts the writer by the unlock budget.
 */
export async function commitUnderIndexWriter(
  checkout: string,
  message: string,
  opts: IndexWriterOptions,
): Promise<IndexWriterCommit> {
  const dir = await mkdtemp(path.join(tmpdir(), 'index-writer-'));
  try {
    const trace = path.join(dir, 'trace2.json');
    const ticks = path.join(dir, 'passes');
    const writer = startIndexWriter(checkout, opts, { trace, ticks, stop: path.join(dir, 'stop') });
    let result: CommandResult;
    try {
      result = await runCommand('git', ['commit', '-m', message], {
        cwd: checkout,
        timeout: opts.timeout ?? 8 * 60_000,
        env: { GIT_TRACE2_EVENT: trace },
      });
    } finally {
      await writer.stop();
    }
    const hookStarted = PRE_COMMIT_STARTED.test(await readIfPresent(trace));
    const unlock = await awaitIndexUnlocked(checkout, opts.unlockBudgetMs ?? UNLOCK_BUDGET_MS).then(
      () => undefined,
      (error: unknown) => (error instanceof Error ? error : new Error(String(error))),
    );
    if (!hookStarted) {
      throw new Error(
        `the pre-commit hook never started, so this attempt tested nothing (exit ${String(result.exitCode)}):\n` +
          result.output.slice(-2000) +
          (unlock === undefined ? '' : `\n${unlock.message}`),
      );
    }
    if (unlock !== undefined) throw unlock;
    return { result, writerPasses: (await readIfPresent(ticks)).length };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

interface WriterFiles {
  /** The commit's trace2 event stream; the writer waits for the hook to start in it. */
  readonly trace: string;
  /** One byte appended per completed pass. */
  readonly ticks: string;
  /** Created to stop the writer. */
  readonly stop: string;
}

/** Start the writer, idle until the hook starts; `stop` returns once it has exited. */
function startIndexWriter(
  checkout: string,
  opts: IndexWriterOptions,
  files: WriterFiles,
): { stop: () => Promise<void> } {
  const pass = opts.iteration ?? `touch '${opts.touched}'; git status >/dev/null 2>&1`;
  const script = [
    `while [ ! -e "$${INDEX_WRITER_STOP_ENV}" ]; do`,
    `  grep -q '${PRE_COMMIT_STARTED.source}' "$GCO_INDEX_WRITER_TRACE" 2>/dev/null && break`,
    '  sleep 0.01',
    'done',
    `while [ ! -e "$${INDEX_WRITER_STOP_ENV}" ]; do`,
    `  ${pass}`,
    '  printf . >> "$GCO_INDEX_WRITER_TICKS"',
    'done',
  ].join('\n');
  const writer = spawn('/bin/sh', ['-c', script], {
    cwd: checkout,
    detached: true,
    stdio: 'ignore',
    env: {
      ...process.env,
      [INDEX_WRITER_STOP_ENV]: files.stop,
      GCO_INDEX_WRITER_TRACE: files.trace,
      GCO_INDEX_WRITER_TICKS: files.ticks,
    },
  });
  const { pid } = writer;
  if (pid !== undefined) trackProcessGroup(pid);
  const exited = new Promise<void>((resolve) => {
    writer.once('exit', () => resolve());
    writer.once('error', () => resolve());
  });
  return {
    stop: async () => {
      await writeFile(files.stop, '');
      const stopped = await Promise.race([exited.then(() => true), delay(STOP_BUDGET_MS).then(() => false)]);
      if (pid !== undefined) {
        if (!stopped) {
          killProcessGroup(pid);
          await exited;
        }
        untrackProcessGroup(pid);
      }
      if (!stopped) {
        throw new Error(`the index writer did not stop within ${String(STOP_BUDGET_MS / 1000)} s of being asked; killed it`);
      }
    },
  };
}

/**
 * Wait, backing off, for `.git/index.lock` to be gone. When it outlasts the
 * budget, remove it, so the next git command does not inherit it, and fail
 * naming it.
 */
async function awaitIndexUnlocked(checkout: string, budgetMs: number): Promise<void> {
  const lock = path.join(checkout, '.git', 'index.lock');
  const deadline = Date.now() + budgetMs;
  for (let wait = 10; await present(lock); wait = Math.min(wait * 2, 250)) {
    if (Date.now() >= deadline) {
      await rm(lock, { force: true });
      throw new Error(
        `${lock} was still held ${String(budgetMs)} ms after the index writer stopped; ` +
          'removed it so the next git command does not inherit it',
      );
    }
    await delay(Math.min(wait, Math.max(deadline - Date.now(), 0)));
  }
}

async function present(file: string): Promise<boolean> {
  return stat(file).then(
    () => true,
    () => false,
  );
}

async function readIfPresent(file: string): Promise<string> {
  return readFile(file, 'utf8').catch(() => '');
}
