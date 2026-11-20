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

import { execFile, spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { killProcessGroup, runCommand, trackProcessGroup, untrackProcessGroup } from './exec.js';
import type { CommandResult } from './exec.js';

/** The writer's environment names the file whose existence tells it to stop. */
export const INDEX_WRITER_STOP_ENV = 'GCO_INDEX_WRITER_STOP';

/**
 * How long a lock may outlast the writer before the call fails. A `git status`
 * holds it for milliseconds; the writer's own passes are over by then.
 */
const UNLOCK_BUDGET_MS = 10_000;

/**
 * How long a stop request may take: the rest of one writer pass. A pass took
 * about 24 ms in Leg E on a laptop (about 1230 passes over 40 cycles of 0.75 s);
 * the budget is a hang guard, not a working limit.
 */
const STOP_BUDGET_MS = 60_000;

/**
 * How long the writer's group may outlive its leader: a killed process
 * finishing its syscall. A group still live after it is killed.
 */
const GROUP_EXIT_BUDGET_MS = 10_000;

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
  /** Overrides {@link STOP_BUDGET_MS}. Unit tests only. */
  readonly stopBudgetMs?: number;
  /** Overrides {@link GROUP_EXIT_BUDGET_MS}. Unit tests only. */
  readonly groupExitBudgetMs?: number;
}

export interface IndexWriterCommit {
  /** The commit, which reached the pre-commit hook. */
  readonly result: CommandResult;
  /**
   * Passes the writer started between the hook's start and the stop request
   * made as the commit exited. A pass is one `touch` and one `git status`.
   */
  readonly writerPasses: number;
}

/**
 * `git commit -m message` with the writer live from the start of the
 * pre-commit hook until the commit exits.
 *
 * Throws when the commit could not run, when the hook never started (the
 * commit failed before it, so the attempt tested nothing), when the writer
 * does not stop and has to be killed, when a process of its group outlives it
 * and has to be killed, and when `index.lock` outlasts the writer by the
 * unlock budget. Each of these that holds is in the message.
 * The unlock step runs on every path, the kill included, and only once the
 * writer's whole process group is gone, so no writer process can create the
 * lock after it.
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
    let result: CommandResult | undefined;
    let commitError: string | undefined;
    try {
      result = await runCommand('git', ['commit', '-m', message], {
        cwd: checkout,
        timeout: opts.timeout ?? 8 * 60_000,
        env: { GIT_TRACE2_EVENT: trace },
      });
    } catch (error) {
      commitError = error instanceof Error ? error.message : String(error);
    }
    const stopError = await writer.stop(opts.stopBudgetMs ?? STOP_BUDGET_MS, opts.groupExitBudgetMs ?? GROUP_EXIT_BUDGET_MS);
    const unlockError = await awaitIndexUnlocked(checkout, opts.unlockBudgetMs ?? UNLOCK_BUDGET_MS);
    const hookStarted = PRE_COMMIT_STARTED.test(await readIfPresent(trace));

    const problems: string[] = [];
    if (commitError !== undefined) problems.push(`the commit could not run: ${commitError}`);
    else if (!hookStarted) problems.push('the pre-commit hook never started, so this attempt tested nothing');
    if (stopError !== undefined) problems.push(stopError);
    if (unlockError !== undefined) problems.push(unlockError);
    if (result === undefined || problems.length > 0) {
      const commit =
        result === undefined
          ? ''
          : `\ncommit: exit ${String(result.exitCode)}${result.timedOut ? ' (timed out)' : ''}\n${result.output.slice(-2000)}`;
      throw new Error(problems.join('\n') + commit);
    }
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

/**
 * Start the writer, idle until the hook starts. `stop` returns once its whole
 * process group is gone, with the reason when any of it had to be killed.
 */
function startIndexWriter(
  checkout: string,
  opts: IndexWriterOptions,
  files: WriterFiles,
): { stop: (budgetMs: number, groupBudgetMs: number) => Promise<string | undefined> } {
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
    stop: async (budgetMs, groupBudgetMs) => {
      await writeFile(files.stop, '');
      const timer = new AbortController();
      const stopped = await Promise.race([
        exited.then(() => true),
        delay(budgetMs, false, { signal: timer.signal }).catch(() => false),
      ]);
      timer.abort();
      const problems: string[] = [];
      if (!stopped) problems.push(`the index writer did not stop within ${String(budgetMs)} ms of being asked; killed it`);
      if (pid !== undefined) {
        if (!stopped) {
          killProcessGroup(pid);
          await exited;
        }
        // The leader's exit is not the group's. A SIGKILLed `git status` dies
        // only when the syscall it is in returns, and that syscall can be the
        // create of `index.lock`; the unlock step must come after it.
        if (!(await awaitGroupGone(pid, groupBudgetMs))) {
          killProcessGroup(pid);
          const gone = await awaitGroupGone(pid, groupBudgetMs);
          problems.push(
            `the index writer's process group ${String(pid)} outlived its leader by ${String(groupBudgetMs)} ms; ` +
              (gone ? 'killed it' : `it was still live ${String(groupBudgetMs)} ms after being killed`),
          );
        }
        untrackProcessGroup(pid);
      }
      return problems.length > 0 ? problems.join('\n') : undefined;
    },
  };
}

/** Wait, polling, until no live process of the group is left; false when it outlives the budget. */
async function awaitGroupGone(pgid: number, budgetMs: number): Promise<boolean> {
  const deadline = Date.now() + budgetMs;
  for (;;) {
    if (!(await groupHasLiveMember(pgid))) return true;
    if (Date.now() >= deadline) return false;
    await delay(10);
  }
}

const execFileAsync = promisify(execFile);

/**
 * Whether the group holds a process that can still act. A zombie cannot, yet
 * signal 0 reaches it, and where nothing reaps orphans (a container whose
 * PID 1 is not an init) a zombie lasts until the container does. So a group
 * signal 0 still reaches is checked with `ps`; if `ps` fails, it counts as live.
 */
async function groupHasLiveMember(pgid: number): Promise<boolean> {
  try {
    process.kill(-pgid, 0);
  } catch {
    return false; // ESRCH: the group is empty
  }
  try {
    const { stdout } = await execFileAsync('ps', ['-A', '-o', 'pgid=,stat=']);
    return liveMembersOfGroup(stdout, pgid) > 0;
  } catch {
    return true;
  }
}

/** Count the processes of `ps -A -o pgid=,stat=` output in group `pgid` that are not zombies. */
export function liveMembersOfGroup(psOutput: string, pgid: number): number {
  let live = 0;
  for (const line of psOutput.split('\n')) {
    const [group, state] = line.trim().split(/\s+/);
    if (group === String(pgid) && state !== undefined && !state.startsWith('Z')) live++;
  }
  return live;
}

/**
 * Wait, backing off, for `.git/index.lock` to be gone. When it outlasts the
 * budget, remove it, so the next git command does not inherit it, and return
 * the reason, naming it.
 */
async function awaitIndexUnlocked(checkout: string, budgetMs: number): Promise<string | undefined> {
  const lock = path.join(checkout, '.git', 'index.lock');
  const deadline = Date.now() + budgetMs;
  for (let wait = 10; await present(lock); wait = Math.min(wait * 2, 250)) {
    if (Date.now() >= deadline) {
      await rm(lock, { force: true });
      return (
        `${lock} was still held ${String(budgetMs)} ms after the index writer stopped; ` +
        'removed it so the next git command does not inherit it'
      );
    }
    await delay(Math.min(wait, Math.max(deadline - Date.now(), 0)));
  }
  return undefined;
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
