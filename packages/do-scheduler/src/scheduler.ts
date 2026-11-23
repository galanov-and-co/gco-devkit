/**
 * `createScheduler()`: the object creates it once, in its constructor, which touches no storage. `schedule()` creates
 * the table at its first call in a wake; `cancel()` and a run never create it.
 */
import { AlarmKeeper } from './alarm.js';
import { Breaker, DEFAULT_MAX_WAKES_PER_HOUR } from './breaker.js';
import { hashSeed, nextMatch } from './cron.js';
import { logFailure, typedFailures } from './errors.js';
import { FailedStep } from './failed.js';
import { isPaused } from './pause.js';
import { OBJECT_WIDE_REF, deleteTask, earliestDueAt, upsertTask } from './queries.js';
import { FIRST_RETRY_MS, runDue } from './run.js';
import { startFindsRearm } from './start.js';
import { readStatus } from './status.js';
import { TABLE_STEPS, TaskTable } from './table.js';
import type { TableStep } from './table.js';
import type { ScheduleWhen, Scheduler, SchedulerOptions, TaskMap, TaskTarget } from './types.js';

export function createScheduler<Tasks extends TaskMap>(
  ctx: DurableObjectState,
  tasks: Tasks,
  options: SchedulerOptions = {},
): Scheduler<Extract<keyof Tasks, string>> {
  return schedulerWithSteps(ctx, tasks, { options, steps: TABLE_STEPS });
}

/** `createScheduler()` over a given list of table steps; the package's own list outside its tests. */
export function schedulerWithSteps<Tasks extends TaskMap>(
  ctx: DurableObjectState,
  tasks: Tasks,
  config: { options: SchedulerOptions; steps: readonly TableStep[] },
): Scheduler<Extract<keyof Tasks, string>> {
  probeStorage(ctx);
  validateTasks(tasks);
  validateOptions(config.options);
  const storage = ctx.storage;
  const objectId = ctx.id.toString();
  const table = new TaskTable(storage, config.steps);
  const earliest = (): number | null => (table.known ? earliestDueAt(storage.sql) : null);
  const paused = isPaused(config.options.paused);
  const breaker = new Breaker(storage, {
    maxWakesPerHour: config.options.maxWakesPerHour ?? DEFAULT_MAX_WAKES_PER_HOUR,
    className: config.options.className ?? 'unknown',
    objectId,
    version: config.options.version,
  });
  const stopped = (): boolean => paused || breaker.tripped;
  const alarm = new AlarmKeeper(storage, earliest, stopped);
  const failedStep = new FailedStep(storage, table);
  const armedEarliest = (): number | null => (table.readable() ? earliestDueAt(storage.sql) : null);
  // Set by a start that found the alarm unset with rows armed; the next call that is not `alarm()` performs it.
  let rearmMarked = false;

  return {
    async schedule(name, when: ScheduleWhen) {
      const ref = refOf(tasks, name, when);
      const now = Date.now();
      const { dueAt, cron } = timeOf(when, hashSeed(objectId, name, ref), now);
      await typedFailures('schedule', async () => {
        table.writable(now);
        upsertTask(storage.sql, { task: name, ref, dueAt, cron, now });
        await alarm.scheduled(dueAt);
        failedStep.maybeRun(now);
      });
    },

    async cancel(name, target: TaskTarget = {}) {
      const ref = refOf(tasks, name, target);
      await typedFailures('cancel', async () => {
        if (!table.readable()) {
          return;
        }
        const removed = deleteTask(storage.sql, name, ref);
        await alarm.cancelled(removed?.dueAt);
        failedStep.maybeRun(Date.now());
      });
    },

    async alarm() {
      // Dropped first: this run's end sets the alarm, so a call landing during the run has nothing to re-arm.
      rearmMarked = false;
      alarm.beginRun();
      // A wake on an object already tripped runs nothing: its tasks wait until the trip clears.
      const alreadyTripped = breaker.tripped;
      if (!alreadyTripped) {
        breaker.countWake(Date.now());
      }
      try {
        if (!alreadyTripped && table.readable()) {
          await runDue({ storage, objectId }, tasks);
        }
      } catch (error) {
        // Never throw from `alarm()`: the platform retries a throwing alarm, each retry a wake of its own.
        logFailure('run', error);
        table.forget();
      }
      await endRun();
    },

    async start() {
      rearmMarked = await startFindsRearm(storage, { table, breaker, paused });
      return rearmMarked;
    },

    get rearmPending() {
      return rearmMarked;
    },

    async rearmIfPending() {
      if (!rearmMarked) {
        return false;
      }
      // Cleared before the first `await`, so a failed re-arm is not retried by every method this call reaches.
      rearmMarked = false;
      try {
        await alarm.rearm(armedEarliest());
      } catch (error) {
        logFailure('rearm', error);
      }
      return true;
    },

    status() {
      return typedFailures('status', () => readStatus(storage, { table, breaker, paused }));
    },

    resetBreaker() {
      return typedFailures('reset_breaker', async () => {
        if (breaker.trip === null) {
          return;
        }
        breaker.clear();
        await alarm.rearm(armedEarliest());
      });
    },
  };

  /**
   * The run's end: the alarm holds the earliest `due_at` or is deleted, and is deleted while the breaker or the pause
   * stops the scheduler, one a handler set included; then the daily step. Never throws. When the earliest `due_at`
   * cannot be read, armed rows may remain, so the alarm is set for a retry rather than deleted.
   */
  async function endRun(): Promise<void> {
    let next: number | null;
    try {
      next = !stopped() && table.readable() ? earliestDueAt(storage.sql) : null;
    } catch (error) {
      logFailure('run_end', error);
      next = Date.now() + FIRST_RETRY_MS;
    }
    try {
      await alarm.endRun(next);
      failedStep.maybeRun(Date.now());
    } catch (error) {
      logFailure('run_end', error);
    }
  }
}

/**
 * A schedule's first `due_at` and its stored `cron`: `at` itself for a task that runs once, the first match after now
 * for a repeating one. Refuses both, neither, a fractional `at` and an expression without five fields.
 */
function timeOf(
  when: ScheduleWhen,
  seed: string,
  now: number,
): { dueAt: number; cron: string | null } {
  const { at, cron } = when as { at?: unknown; cron?: unknown };
  if (at !== undefined && cron !== undefined) {
    throw new TypeError('do-scheduler: a task runs once at `at` or repeats on `cron`, never both');
  }
  if (cron !== undefined) {
    if (typeof cron !== 'string') {
      throw new TypeError('do-scheduler: `cron` must be a five-field cron expression');
    }
    return { dueAt: nextMatch(cron, seed, now), cron };
  }
  if (!Number.isSafeInteger(at)) {
    throw new TypeError(
      `do-scheduler: \`at\` must be a whole number of Unix milliseconds, got ${String(at)}`,
    );
  }
  return { dueAt: at as number, cron: null };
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

/** The scheduler needs a SQLite-backed object: without `sql` and the synchronous `kv`, refuse at construction. */
function probeStorage(ctx: DurableObjectState): void {
  const storage = ctx.storage as Partial<DurableObjectStorage>;
  if (typeof storage.sql?.exec !== 'function' || typeof storage.kv?.get !== 'function') {
    throw new TypeError(
      'do-scheduler: the object has no SQLite storage (`ctx.storage.sql` and `ctx.storage.kv`); declare its class in `new_sqlite_classes`',
    );
  }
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
  const { paused, className } = options;
  if (paused !== undefined && typeof paused !== 'boolean' && typeof paused !== 'string') {
    throw new TypeError('do-scheduler: `paused` must be a boolean or the text of an env var');
  }
  if (className !== undefined && (typeof className !== 'string' || className === '')) {
    throw new TypeError('do-scheduler: `className` must be non-empty text');
  }
}
