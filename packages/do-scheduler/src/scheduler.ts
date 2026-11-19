/**
 * `createScheduler()`: the object creates it once, in its constructor, which touches no storage. `schedule()` creates
 * the table at its first call in a wake; `cancel()` and a run never create it.
 */
import { AlarmKeeper } from './alarm.js';
import { FailedStep } from './failed.js';
import { errorFields, log } from './log.js';
import { OBJECT_WIDE_REF, deleteTask, earliestDueAt, upsertOnce } from './queries.js';
import { runDue } from './run.js';
import { TaskTable } from './table.js';
import type { Scheduler, ScheduleOnce, SchedulerOptions, TaskMap, TaskTarget } from './types.js';

export function createScheduler<Tasks extends TaskMap>(
  ctx: DurableObjectState,
  tasks: Tasks,
  options: SchedulerOptions = {},
): Scheduler<Extract<keyof Tasks, string>> {
  validateTasks(tasks);
  validateOptions(options);
  const storage = ctx.storage;
  const table = new TaskTable(storage);
  const earliest = (): number | null => (table.known ? earliestDueAt(storage.sql) : null);
  const alarm = new AlarmKeeper(storage, earliest);
  const failedStep = new FailedStep(storage, table);

  return {
    async schedule(name, when: ScheduleOnce) {
      const ref = refOf(tasks, name, when);
      if (typeof when.at !== 'number' || !Number.isFinite(when.at)) {
        throw new TypeError(
          `do-scheduler: \`at\` must be a finite number of Unix milliseconds, got ${String(when.at)}`,
        );
      }
      const now = Date.now();
      table.writable(now);
      upsertOnce(storage.sql, { task: name, ref, dueAt: when.at, now });
      await alarm.scheduled(when.at);
      failedStep.maybeRun(now);
    },

    async cancel(name, target: TaskTarget = {}) {
      const ref = refOf(tasks, name, target);
      if (!table.readable()) {
        return;
      }
      const removed = deleteTask(storage.sql, name, ref);
      await alarm.cancelled(removed?.dueAt);
      failedStep.maybeRun(Date.now());
    },

    async alarm() {
      alarm.beginRun();
      try {
        if (table.readable()) {
          await runDue(storage, tasks);
        }
      } catch (error) {
        // Never throw from `alarm()`: the platform retries a throwing alarm, each retry a wake of its own.
        log('error', 'scheduler_run_failed', errorFields(error));
        table.forget();
      }
      await endRun();
    },
  };

  /** The run's end: the alarm holds the earliest `due_at` or is deleted; then the daily step. Never throws. */
  async function endRun(): Promise<void> {
    let next: number | null = null;
    try {
      next = table.readable() ? earliestDueAt(storage.sql) : null;
    } catch (error) {
      log('error', 'scheduler_run_failed', errorFields(error));
    }
    try {
      await alarm.endRun(next);
      failedStep.maybeRun(Date.now());
    } catch (error) {
      log('error', 'scheduler_run_failed', errorFields(error));
    }
  }
}

function refOf(tasks: TaskMap, name: string, target: TaskTarget): string {
  if (!Object.hasOwn(tasks, name)) {
    throw new TypeError(`do-scheduler: no task named "${name}"`);
  }
  if (target.ref === undefined) {
    return OBJECT_WIDE_REF;
  }
  if (typeof target.ref !== 'string' || target.ref === OBJECT_WIDE_REF) {
    throw new TypeError(
      'do-scheduler: `ref` must be a non-empty string, or left out for an object-wide task',
    );
  }
  return target.ref;
}

function validateTasks(tasks: TaskMap): void {
  for (const [name, definition] of Object.entries(tasks)) {
    if (typeof definition.run !== 'function') {
      throw new TypeError(`do-scheduler: task "${name}" has no \`run\` function`);
    }
    const { attempts } = definition;
    if (attempts !== undefined && (!Number.isInteger(attempts) || attempts < 1)) {
      throw new TypeError(
        `do-scheduler: task "${name}" needs \`attempts\` to be a whole number of at least 1`,
      );
    }
  }
}

function validateOptions(options: SchedulerOptions): void {
  const { maxWakesPerHour } = options;
  if (
    maxWakesPerHour !== undefined &&
    (!Number.isInteger(maxWakesPerHour) || maxWakesPerHour < 1)
  ) {
    throw new TypeError('do-scheduler: `maxWakesPerHour` must be a whole number of at least 1');
  }
}
