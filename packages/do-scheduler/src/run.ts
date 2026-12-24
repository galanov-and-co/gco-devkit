/**
 * A run: the due tasks, a batch at a time, until none is due or the wake has run `DUE_BATCH` handlers; the run's end
 * arms the alarm for the rest at once as the guard allows, so a chain of new refs that are already due is counted wake
 * by wake.
 * Each task's attempt and next try are written before its handler runs, so a handler that kills the object cannot loop:
 * the retried alarm finds the task not yet due. A success deletes a task that runs once, or moves a repeating one to
 * its first match after now, only if `due_at` still holds the written value, so a task scheduled again during its run
 * is kept. A repeating task's last failed attempt keeps its next match. A handler may empty the object's storage: with
 * the table gone, the run is over.
 */
import { hashSeed, nextMatch } from './cron.js';
import { errorFields, log } from './log.js';
import {
  OBJECT_WIDE_REF,
  advanceIfUnchanged,
  deleteIfUnchanged,
  dueTasks,
  holdsWritten,
  writeAhead,
} from './queries.js';
import type { DueTask } from './queries.js';
import type { TaskTable } from './table.js';
import type { TaskMap, TaskRun } from './types.js';

export const DEFAULT_ATTEMPTS = 3;
/** The wait after a first failed attempt; each later wait doubles it. */
export const FIRST_RETRY_MS = 60_000;
/** How many due rows one read takes beyond those this wake has run, and the most handlers one wake runs. */
export const DUE_BATCH = 50;

/** When the try after `attempt` runs, or `null` after the last. */
export function nextTry(attempt: number, attempts: number, now: number): number | null {
  return attempt < attempts ? now + FIRST_RETRY_MS * 2 ** (attempt - 1) : null;
}

/** Which object a run is in, and its storage. */
export interface RunContext {
  storage: DurableObjectStorage;
  /** The object's id, which seeds `H` in its repeating tasks. */
  objectId: string;
  table: TaskTable;
}

export async function runDue(context: RunContext, tasks: TaskMap): Promise<void> {
  const { storage } = context;
  const ran = new Set<string>();
  for (;;) {
    // A task a handler scheduled again for a time already past stays due; the run's end arms the alarm for it as the
    // guard allows, so it runs in a later wake rather than again in this one. The read takes as many more rows as have
    // run.
    const fresh = dueTasks(storage.sql, Date.now(), DUE_BATCH + ran.size).filter(
      (row) => !ran.has(key(row)),
    );
    if (fresh.length === 0) {
      return;
    }
    for (const row of fresh) {
      if (await runOne(context, tasks, row)) {
        ran.add(key(row));
        if (ran.size === DUE_BATCH || !context.table.exists()) {
          return;
        }
      }
    }
  }
}

/** Runs one due row; `false` when the row changed since the due read, and nothing ran. */
async function runOne(context: RunContext, tasks: TaskMap, row: DueTask): Promise<boolean> {
  const { storage, table } = context;
  const definition = Object.hasOwn(tasks, row.task) ? tasks[row.task] : undefined;
  const now = Date.now();
  if (definition === undefined) {
    // A task the code no longer registers would stay due forever and wake the object on every alarm.
    const attempts = row.attempts + 1;
    const written = writeAhead(storage.sql, row, { attempts, dueAt: null, failedAt: now, now });
    if (written) {
      log('error', 'scheduler_task_unknown', { task: row.task, ref: row.ref });
    }
    return written;
  }
  const attempts = definition.attempts ?? DEFAULT_ATTEMPTS;
  // A repeating task that gave up at an earlier match holds its last attempt's number: its next match starts again.
  const attempt = row.cron !== null && row.attempts >= attempts ? 1 : row.attempts + 1;
  const retry = nextTry(attempt, attempts, now);
  const last = retry === null;
  // After its last attempt a repeating task keeps its next match.
  const dueAt = last && row.cron !== null ? matchAfter(context, row, row.cron, now) : retry;
  // Ahead of a last attempt the row is written as failed, so a handler that kills the object leaves it failed
  // rather than unmarked; a success deletes it, or clears `failed_at` of a repeating one.
  const failedAt = last ? now : null;
  // An earlier handler in this run, or a concurrent call, may have cancelled the row or changed its `due_at`, `cron`
  // or `attempts` since the due read: this read does not run it, and a later one does if it is still due.
  if (!writeAhead(storage.sql, row, { attempts: attempt, dueAt, failedAt, now })) {
    return false;
  }
  // Committed before the handler runs: without the wait, a handler that resets the object takes the write with it.
  await storage.sync();

  const run: TaskRun = { ref: row.ref === OBJECT_WIDE_REF ? undefined : row.ref, attempt };
  const written = { task: row.task, ref: row.ref, dueAt, attempts: attempt };
  try {
    await definition.run(run);
  } catch (error) {
    // A task scheduled again or cancelled during its attempt is no longer this run's: the failure neither retries it
    // nor gives it up, and is logged with no next try of its own.
    if (table.exists() && holdsWritten(storage.sql, written)) {
      await failed({ definition, run, error, nextTry: retry, task: row.task });
    } else {
      log('warn', 'scheduler_task_failed', {
        task: row.task,
        ref: run.ref,
        attempt,
        ...errorFields(error),
      });
    }
    return true;
  }
  if (!table.exists()) {
    return true;
  }
  if (row.cron === null) {
    deleteIfUnchanged(storage.sql, written);
  } else {
    const done = Date.now();
    advanceIfUnchanged(storage.sql, written, {
      dueAt: matchAfter(context, row, row.cron, done),
      now: done,
    });
  }
  return true;
}

/**
 * A repeating task's first match after `now`, so the matches missed while the object slept become one run. `null`,
 * logged, when its expression no longer parses: the row then stops rather than staying due.
 */
function matchAfter(context: RunContext, row: DueTask, cron: string, now: number): number | null {
  try {
    return nextMatch(cron, hashSeed(context.objectId, row.task, row.ref), now);
  } catch (error) {
    log('error', 'scheduler_cron_invalid', {
      task: row.task,
      ref: row.ref === OBJECT_WIDE_REF ? undefined : row.ref,
      cron,
      ...errorFields(error),
    });
    return null;
  }
}

async function failed(failure: {
  definition: TaskMap[string];
  run: TaskRun;
  error: unknown;
  nextTry: number | null;
  task: string;
}): Promise<void> {
  const { definition, run, error, task } = failure;
  const fields = { task, ref: run.ref, attempt: run.attempt, ...errorFields(error) };
  if (failure.nextTry !== null) {
    log('warn', 'scheduler_task_failed', { ...fields, nextTry: failure.nextTry });
    return;
  }
  if (definition.giveUp !== undefined) {
    try {
      await definition.giveUp({ ...run, error });
    } catch (giveUpError) {
      log('error', 'scheduler_give_up_failed', { task, ref: run.ref, ...errorFields(giveUpError) });
    }
  }
  log('error', 'scheduler_task_gave_up', fields);
}

function key(row: DueTask): string {
  return JSON.stringify([row.task, row.ref]);
}
