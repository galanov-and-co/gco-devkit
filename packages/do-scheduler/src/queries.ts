/**
 * Every statement the scheduler runs on its table, with typed rows. No statement reads the whole table except the
 * daily failed-task read. The two reads of armed rows filter on `due_at`, so SQLite serves them from the partial
 * index `__scheduled_task_by_due_at`.
 */
import { TABLE } from './table.js';

/** A task's stored `ref` for an object-wide task: the key's columns cannot be null. */
export const OBJECT_WIDE_REF = '';

/** The due read: armed rows due by a time, in due order, a batch at a time. */
export const DUE_SQL = `SELECT task, ref, due_at, attempts FROM ${TABLE}
  WHERE due_at IS NOT NULL AND due_at <= ? ORDER BY due_at LIMIT ?`;

/** The earliest-due read the run's end and every re-arm make. */
export const EARLIEST_SQL = `SELECT due_at FROM ${TABLE} WHERE due_at IS NOT NULL ORDER BY due_at LIMIT 1`;

// A type, not an interface: `exec`'s row type must satisfy `Record<string, SqlStorageValue>`, which an interface
// does not.
// eslint-disable-next-line @typescript-eslint/consistent-type-definitions -- see above
type DueRow = { task: string; ref: string; due_at: number; attempts: number };

export interface DueTask {
  task: string;
  ref: string;
  dueAt: number;
  attempts: number;
}

export interface FailedTask {
  task: string;
  ref: string;
  failedAt: number;
}

/** Schedules a task that runs once, replacing the row under the same name and ref. */
export function upsertOnce(
  sql: SqlStorage,
  row: { task: string; ref: string; dueAt: number; now: number },
): void {
  sql
    .exec(
      `INSERT INTO ${TABLE} (task, ref, due_at, cron, attempts, failed_at, created_at, updated_at)
       VALUES (?, ?, ?, NULL, 0, NULL, ?, ?)
       ON CONFLICT (task, ref) DO UPDATE SET
         due_at = excluded.due_at, cron = NULL, attempts = 0, failed_at = NULL, updated_at = excluded.updated_at`,
      row.task,
      row.ref,
      row.dueAt,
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

export function dueTasks(sql: SqlStorage, now: number, limit: number): DueTask[] {
  return sql
    .exec<DueRow>(DUE_SQL, now, limit)
    .toArray()
    .map((row) => ({ task: row.task, ref: row.ref, dueAt: row.due_at, attempts: row.attempts }));
}

export function earliestDueAt(sql: SqlStorage): number | null {
  const row = sql.exec<{ due_at: number }>(EARLIEST_SQL).toArray()[0];
  return row === undefined ? null : row.due_at;
}

/**
 * The write before a handler runs: its attempt number, its next try, and `failed_at` ahead of a last attempt. It
 * applies only while the row still holds what the due read saw (`seen`), and says whether it did: a row cancelled or
 * scheduled again since the read is left as it is, and its handler does not run.
 */
export function writeAhead(
  sql: SqlStorage,
  seen: DueTask,
  next: { attempts: number; dueAt: number | null; failedAt: number | null; now: number },
): boolean {
  return (
    sql
      .exec(
        `UPDATE ${TABLE} SET attempts = ?, due_at = ?, failed_at = ?, updated_at = ?
         WHERE task = ? AND ref = ? AND due_at = ? AND attempts = ? RETURNING 1`,
        next.attempts,
        next.dueAt,
        next.failedAt,
        next.now,
        seen.task,
        seen.ref,
        seen.dueAt,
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
 * The daily step's read of the failed rows, in one scan of the table: their count, and the oldest `limit` of them.
 * The count is a window over every failed row, taken before the limit.
 */
export function failedTasks(
  sql: SqlStorage,
  limit: number,
): { count: number; oldest: FailedTask[] } {
  const rows = sql
    .exec<{ task: string; ref: string; failed_at: number; count: number }>(
      `SELECT task, ref, failed_at, COUNT(*) OVER () AS count FROM ${TABLE}
       WHERE failed_at IS NOT NULL ORDER BY failed_at LIMIT ?`,
      limit,
    )
    .toArray();
  return {
    count: rows[0]?.count ?? 0,
    oldest: rows.map((row) => ({ task: row.task, ref: row.ref, failedAt: row.failed_at })),
  };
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

/** Deletes failed rows that hold no next run and failed before `before`. */
export function deleteFailedBefore(sql: SqlStorage, before: number): void {
  sql.exec(`DELETE FROM ${TABLE} WHERE due_at IS NULL AND failed_at < ?`, before).toArray();
}
