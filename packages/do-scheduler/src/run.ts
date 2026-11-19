/**
 * A run: the due tasks, a batch at a time, until none is due. Each task's attempt and next try are written before its
 * handler runs, so a handler that kills the object cannot loop: the retried alarm finds the task not yet due. A
 * success deletes a task that runs once only if `due_at` still holds the written value, so a task scheduled again
 * during its run is kept.
 */
import { errorFields, log } from './log.js';
import { OBJECT_WIDE_REF, deleteIfUnchanged, dueTasks, writeAhead } from './queries.js';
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
    const fresh = dueTasks(storage.sql, Date.now(), DUE_BATCH).filter((row) => !ran.has(key(row)));
    // A task a handler scheduled again for a time already past stays due; the run's end arms the alarm for it, so
    // it runs in the next wake rather than again in this one.
    if (fresh.length === 0) {
      return;
    }
    for (const row of fresh) {
      ran.add(key(row));
      await runOne(storage, tasks, row);
    }
  }
}

async function runOne(storage: DurableObjectStorage, tasks: TaskMap, row: DueTask): Promise<void> {
  const definition = Object.hasOwn(tasks, row.task) ? tasks[row.task] : undefined;
  const attempt = row.attempts + 1;
  const now = Date.now();
  if (definition === undefined) {
    // A task the code no longer registers would stay due forever and wake the object on every alarm.
    writeAhead(storage.sql, {
      task: row.task,
      ref: row.ref,
      attempts: attempt,
      dueAt: null,
      failedAt: now,
      now,
    });
    log('error', 'scheduler_task_unknown', { task: row.task, ref: row.ref });
    return;
  }
  const attempts = definition.attempts ?? DEFAULT_ATTEMPTS;
  const dueAt = nextTry(attempt, attempts, now);
  // Ahead of a last attempt the row is written as failed, so a handler that kills the object leaves it failed
  // rather than unarmed and unmarked; a success deletes it.
  const failedAt = dueAt === null ? now : null;
  writeAhead(storage.sql, {
    task: row.task,
    ref: row.ref,
    attempts: attempt,
    dueAt,
    failedAt,
    now,
  });
  // Committed before the handler runs: without the wait, a handler that resets the object takes the write with it.
  await storage.sync();

  const run: TaskRun = { ref: row.ref === OBJECT_WIDE_REF ? undefined : row.ref, attempt };
  try {
    await definition.run(run);
  } catch (error) {
    await failed({ definition, run, error, nextTry: dueAt, task: row.task });
    return;
  }
  deleteIfUnchanged(storage.sql, { task: row.task, ref: row.ref, dueAt });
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
