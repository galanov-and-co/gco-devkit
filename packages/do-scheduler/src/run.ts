/**
 * A run: the due tasks, a batch at a time, until none is due. Each task's attempt and next try are written before its
 * handler runs, so a handler that kills the object cannot loop: the retried alarm finds the task not yet due. A
 * success deletes a task that runs once only if `due_at` still holds the written value, so a task scheduled again
 * during its run is kept.
 */
import { errorFields, log } from './log.js';
import {
  OBJECT_WIDE_REF,
  deleteIfUnchanged,
  dueTasks,
  holdsWritten,
  writeAhead,
} from './queries.js';
import type { DueTask } from './queries.js';
import type { TaskMap, TaskRun } from './types.js';

export const DEFAULT_ATTEMPTS = 3;
/** The wait after a first failed attempt; each later wait doubles it. */
export const FIRST_RETRY_MS = 60_000;
/** How many due rows one read takes. */
export const DUE_BATCH = 50;

/** When the try after `attempt` runs, or `null` after the last. */
export function nextTry(attempt: number, attempts: number, now: number): number | null {
  return attempt < attempts ? now + FIRST_RETRY_MS * 2 ** (attempt - 1) : null;
}

export async function runDue(storage: DurableObjectStorage, tasks: TaskMap): Promise<void> {
  const ran = new Set<string>();
  for (;;) {
    // A task a handler scheduled again for a time already past stays due; the run's end arms the alarm for it, so
    // it runs in the next wake rather than again in this one. The read takes as many more rows as have run, so such
    // rows never crowd out the due rows behind them.
    const fresh = dueTasks(storage.sql, Date.now(), DUE_BATCH + ran.size).filter(
      (row) => !ran.has(key(row)),
    );
    if (fresh.length === 0) {
      return;
    }
    for (const row of fresh) {
      if (await runOne(storage, tasks, row)) {
        ran.add(key(row));
      }
    }
  }
}

/** Runs one due row; `false` when the row changed since the due read, and nothing ran. */
async function runOne(
  storage: DurableObjectStorage,
  tasks: TaskMap,
  row: DueTask,
): Promise<boolean> {
  const definition = Object.hasOwn(tasks, row.task) ? tasks[row.task] : undefined;
  const attempt = row.attempts + 1;
  const now = Date.now();
  if (definition === undefined) {
    // A task the code no longer registers would stay due forever and wake the object on every alarm.
    if (writeAhead(storage.sql, row, { attempts: attempt, dueAt: null, failedAt: now, now })) {
      log('error', 'scheduler_task_unknown', { task: row.task, ref: row.ref });
    }
    return true;
  }
  const attempts = definition.attempts ?? DEFAULT_ATTEMPTS;
  const dueAt = nextTry(attempt, attempts, now);
  // Ahead of a last attempt the row is written as failed, so a handler that kills the object leaves it failed
  // rather than unarmed and unmarked; a success deletes it.
  const failedAt = dueAt === null ? now : null;
  // An earlier handler in this run, or a concurrent call, may have cancelled the row or scheduled it again since the
  // due read: then it is not this run's to run.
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
    if (holdsWritten(storage.sql, written)) {
      await failed({ definition, run, error, nextTry: dueAt, task: row.task });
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
  deleteIfUnchanged(storage.sql, written);
  return true;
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
