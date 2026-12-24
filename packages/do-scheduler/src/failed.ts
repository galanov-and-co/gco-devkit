/**
 * The daily failed-task step. It rides on wakes that happen anyway, the end of an alarm run, a `scheduleTask()` or a
 * `cancelTask()`, and runs at most once a day per object, except that a step that deleted a full batch runs again at the
 * next of them. It never arms the alarm, or every object that ever scheduled would wake daily for good, and never
 * creates the table. It logs the failed tasks and deletes failed rows that hold no next run and failed more than 30
 * days ago.
 */
import { log } from './log.js';
import { FAILED_DELETE_LIMIT, deleteFailedBefore, failedTasks } from './queries.js';
import { FAILED_CHECKED_KEY } from './table.js';
import type { TaskTable } from './table.js';

export const DAY_MS = 86_400_000;
export const FAILED_RETENTION_MS = 30 * DAY_MS;
/** How many failed tasks one log line names, oldest first. */
export const FAILED_LOG_LIMIT = 100;

export class FailedStep {
  #checkedAt: number | null | undefined;

  constructor(
    private readonly storage: DurableObjectStorage,
    private readonly table: TaskTable,
  ) {}

  /** Runs the step when the table exists and a day has passed since its last run. */
  maybeRun(now: number): void {
    if (!this.table.exists()) {
      return;
    }
    if (this.#checkedAt === undefined) {
      const stored = this.storage.kv.get<number>(FAILED_CHECKED_KEY);
      this.#checkedAt = typeof stored === 'number' ? stored : null;
    }
    if (this.#checkedAt !== null && now - this.#checkedAt < DAY_MS) {
      return;
    }
    const { count, oldest } = failedTasks(this.storage.sql, FAILED_LOG_LIMIT);
    const first = oldest[0];
    if (first !== undefined) {
      // Flat fields: the tasks as one JSON text of [task, ref] pairs, oldest first.
      log('warn', 'scheduler_failed_tasks', {
        count,
        oldestFailedAt: first.failedAt,
        tasks: JSON.stringify(oldest.map((task) => [task.task, task.ref])),
      });
    }
    // The read is oldest first: only when its first row is past retention is there a row to delete.
    if (
      first !== undefined &&
      first.failedAt < now - FAILED_RETENTION_MS &&
      deleteFailedBefore(this.storage.sql, now - FAILED_RETENTION_MS) === FAILED_DELETE_LIMIT
    ) {
      // A backlog may remain: the time stays unstored, so the next run end, `scheduleTask()` or `cancelTask()` continues.
      return;
    }
    this.storage.kv.put(FAILED_CHECKED_KEY, now);
    this.#checkedAt = now;
  }
}
