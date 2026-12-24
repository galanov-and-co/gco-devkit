/**
 * Every read and write of the scheduler's rows. The two reads of armed rows filter on `due_at` and use the partial
 * index `__scheduled_task_by_due_at`; the failed-task count and list use `__scheduled_task_by_failed_at`, and the
 * daily step's delete uses `__scheduled_task_ended_by_failed_at`.
 */
import { ENDED_INDEX, TABLE } from './table.js';
import type { ScheduledTask } from './types.js';

/** A task's stored `ref` for an object-wide task: the key's columns cannot be null. */
export const OBJECT_WIDE_REF = '';

/** The due read: armed rows due by a time, in due order, a batch at a time. */
export const DUE_SQL = `SELECT task, ref, due_at, cron, attempts FROM ${TABLE}
  WHERE due_at IS NOT NULL AND due_at <= ? ORDER BY due_at LIMIT ?`;

/** The earliest-due read the run's end and every re-arm make. */
export const EARLIEST_SQL = `SELECT due_at FROM ${TABLE} WHERE due_at IS NOT NULL ORDER BY due_at LIMIT 1`;

// A type, not an interface: `exec`'s row type must satisfy `Record<string, SqlStorageValue>`, which an interface
// does not.
// eslint-disable-next-line @typescript-eslint/consistent-type-definitions -- see above
type DueRow = { task: string; ref: string; due_at: number; cron: string | null; attempts: number };

export interface DueTask {
  task: string;
  ref: string;
  dueAt: number;
  /** The task's cron expression; `null` for a task that runs once. */
  cron: string | null;
  attempts: number;
}

export interface FailedTask {
  task: string;
  ref: string;
  failedAt: number;
}

/**
 * Schedules a task, replacing the row under the same name and ref: once when `cron` is `null`, else repeating on
 * `cron` from `dueAt`, its first match.
 */
export function upsertTask(
  sql: SqlStorage,
  row: { task: string; ref: string; dueAt: number; cron: string | null; now: number },
): void {
  sql
    .exec(
      `INSERT INTO ${TABLE} (task, ref, due_at, cron, attempts, failed_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, 0, NULL, ?, ?)
       ON CONFLICT (task, ref) DO UPDATE SET
         due_at = excluded.due_at, cron = excluded.cron, attempts = 0, failed_at = NULL,
         updated_at = excluded.updated_at`,
      row.task,
      row.ref,
      row.dueAt,
      row.cron,
      row.now,
      row.now,
    )
    .toArray();
}

/** Deletes a task's row; `undefined` when there was none, else the `due_at` it held. */
export function deleteTask(
  sql: SqlStorage,
  task: string,
  ref: string,
): { dueAt: number | null } | undefined {
  const rows = sql
    .exec<{ due_at: number | null }>(
      `DELETE FROM ${TABLE} WHERE task = ? AND ref = ? RETURNING due_at`,
      task,
      ref,
    )
    .toArray();
  const row = rows[0];
  return row === undefined ? undefined : { dueAt: row.due_at };
}

/** One task's row, read by its key: its cron, next due time and tries. `undefined` when there is none. */
export function taskByKey(sql: SqlStorage, task: string, ref: string): ScheduledTask | undefined {
  const row = sql
    .exec<{ cron: string | null; due_at: number | null; attempts: number }>(
      `SELECT cron, due_at, attempts FROM ${TABLE} WHERE task = ? AND ref = ?`,
      task,
      ref,
    )
    .toArray()[0];
  return row === undefined
    ? undefined
    : { cron: row.cron, dueAt: row.due_at, attempts: row.attempts };
}

export function dueTasks(sql: SqlStorage, now: number, limit: number): DueTask[] {
  return sql
    .exec<DueRow>(DUE_SQL, now, limit)
    .toArray()
    .map((row) => ({
      task: row.task,
      ref: row.ref,
      dueAt: row.due_at,
      cron: row.cron,
      attempts: row.attempts,
    }));
}

export function earliestDueAt(sql: SqlStorage): number | null {
  const row = sql.exec<{ due_at: number }>(EARLIEST_SQL).toArray()[0];
  return row === undefined ? null : row.due_at;
}

/**
 * The write before a handler runs: its attempt number, its next try, and `failed_at` ahead of a last attempt. A
 * `failedAt` of `null` keeps the row's own, so a repeating task that gave up at an earlier match stays failed until a
 * success clears it. It applies only while the row still holds what the due read saw (`seen`), and says whether it
 * did: a row that no longer matches is left as it is, and that read does not run it.
 */
export function writeAhead(
  sql: SqlStorage,
  seen: DueTask,
  next: { attempts: number; dueAt: number | null; failedAt: number | null; now: number },
): boolean {
  return (
    sql
      .exec(
        `UPDATE ${TABLE} SET attempts = ?, due_at = ?, failed_at = COALESCE(?, failed_at), updated_at = ?
         WHERE task = ? AND ref = ? AND due_at = ? AND cron IS ? AND attempts = ? RETURNING 1`,
        next.attempts,
        next.dueAt,
        next.failedAt,
        next.now,
        seen.task,
        seen.ref,
        seen.dueAt,
        seen.cron,
        seen.attempts,
      )
      .toArray().length === 1
  );
}

/**
 * Deletes a finished task only if the row still holds what the run wrote. A schedule since then resets `attempts` to
 * 0, which no write-ahead writes, so a task scheduled again is kept even for the very time the run wrote.
 */
export function deleteIfUnchanged(
  sql: SqlStorage,
  row: { task: string; ref: string; dueAt: number | null; attempts: number },
): void {
  sql
    .exec(
      `DELETE FROM ${TABLE} WHERE task = ? AND ref = ? AND due_at IS ? AND attempts = ?`,
      row.task,
      row.ref,
      row.dueAt,
      row.attempts,
    )
    .toArray();
}

/**
 * Moves a repeating task that succeeded to its next match, `null` when it has none, and clears its attempts and
 * `failed_at`, only if the row still holds what the run wrote, as `deleteIfUnchanged()` does for a task that runs once.
 * With no next match the row is marked failed instead, so it neither stays armed nor loses its record.
 */
export function advanceIfUnchanged(
  sql: SqlStorage,
  row: { task: string; ref: string; dueAt: number | null; attempts: number },
  next: { dueAt: number | null; now: number },
): void {
  sql
    .exec(
      `UPDATE ${TABLE} SET due_at = ?, attempts = 0, failed_at = ?, updated_at = ?
       WHERE task = ? AND ref = ? AND due_at IS ? AND attempts = ?`,
      next.dueAt,
      next.dueAt === null ? next.now : null,
      next.now,
      row.task,
      row.ref,
      row.dueAt,
      row.attempts,
    )
    .toArray();
}

/** Where the failed-row count stops: a count of this value means this many or more. */
export const FAILED_COUNT_LIMIT = 1000;
/** The most failed rows one daily step deletes. */
export const FAILED_DELETE_LIMIT = 1000;

export const FAILED_COUNT_SQL = `SELECT COUNT(*) AS count FROM
  (SELECT 1 FROM ${TABLE} WHERE failed_at IS NOT NULL LIMIT ?)`;
export const FAILED_LIST_SQL = `SELECT task, ref, failed_at FROM ${TABLE}
  WHERE failed_at IS NOT NULL ORDER BY failed_at LIMIT ?`;
export const DELETE_FAILED_SQL = `DELETE FROM ${TABLE} WHERE (task, ref) IN
  (SELECT task, ref FROM ${TABLE} INDEXED BY ${ENDED_INDEX}
   WHERE failed_at IS NOT NULL AND due_at IS NULL AND failed_at < ? ORDER BY failed_at LIMIT ?)
  RETURNING 1`;

/** The read of the failed rows, for `status()` and the daily step: their count, up to its limit, and the oldest `limit`. */
export function failedTasks(
  sql: SqlStorage,
  limit: number,
): { count: number; oldest: FailedTask[] } {
  const { count } = sql.exec<{ count: number }>(FAILED_COUNT_SQL, FAILED_COUNT_LIMIT).one();
  const rows = sql
    .exec<{ task: string; ref: string; failed_at: number }>(FAILED_LIST_SQL, limit)
    .toArray();
  return {
    count,
    oldest: rows.map((row) => ({ task: row.task, ref: row.ref, failedAt: row.failed_at })),
  };
}

/** How many armed rows, soonest first, the retried-task read looks through: a retry is due within minutes. */
export const RETRYING_SCAN_LIMIT = 1000;

export const RETRYING_SQL = `SELECT task, ref, attempts, due_at FROM
  (SELECT task, ref, attempts, due_at, failed_at FROM ${TABLE}
   WHERE due_at IS NOT NULL ORDER BY due_at LIMIT ?)
  WHERE attempts > 0 AND failed_at IS NULL ORDER BY due_at LIMIT ?`;

/** The tasks tried at least once and waiting for their next try, soonest first, for `status()`. */
export function retryingTasks(
  sql: SqlStorage,
  limit: number,
): { task: string; ref: string; attempts: number; dueAt: number }[] {
  return sql
    .exec<{ task: string; ref: string; attempts: number; due_at: number }>(
      RETRYING_SQL,
      RETRYING_SCAN_LIMIT,
      limit,
    )
    .toArray()
    .map((row) => ({ task: row.task, ref: row.ref, attempts: row.attempts, dueAt: row.due_at }));
}

/** Whether a task's row still holds what a run wrote: no schedule and no other run since. */
export function holdsWritten(
  sql: SqlStorage,
  row: { task: string; ref: string; dueAt: number | null; attempts: number },
): boolean {
  return (
    sql
      .exec(
        `SELECT 1 FROM ${TABLE} WHERE task = ? AND ref = ? AND due_at IS ? AND attempts = ?`,
        row.task,
        row.ref,
        row.dueAt,
        row.attempts,
      )
      .toArray().length === 1
  );
}

/** Deletes up to a batch of the oldest failed rows that hold no next run and failed before `before`; returns how many. */
export function deleteFailedBefore(sql: SqlStorage, before: number): number {
  return sql.exec(DELETE_FAILED_SQL, before, FAILED_DELETE_LIMIT).toArray().length;
}
