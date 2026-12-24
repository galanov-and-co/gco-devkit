/** What a task's handler is given: the row it runs for and which attempt this is (1 for the first). */
export interface TaskRun {
  /** The `ref` the task was scheduled with; `undefined` for an object-wide task. */
  ref: string | undefined;
  attempt: number;
}

/** A task's handler and its retry policy, registered under its name when the object creates the scheduler. */
export interface TaskDefinition {
  /** Runs when the task is due. A throw or rejection is a failed attempt. */
  run(task: TaskRun): Promise<void> | void;
  /** How many attempts the task gets before it gives up; 3 when left out. */
  attempts?: number;
  /** Runs after the last attempt fails, best effort. The row was already marked failed, ahead of that attempt. */
  giveUp?(task: TaskRun & { error: unknown }): Promise<void> | void;
}

/** Every task an object can schedule, by name. */
export type TaskMap = Record<string, TaskDefinition>;

export interface SchedulerOptions {
  /** The breaker's limit on alarm wakes in an hour; 1,000 when left out. The wake past it trips. */
  maxWakesPerHour?: number;
  /** The object's class, named in the trip event. */
  className?: string;
  /** The code version the object runs, from its version metadata binding: recorded by a trip, compared at start. */
  version?: SchedulerVersion;
  /**
   * The pause switch, from an env var as it stands: every value but `undefined`, `null`, `false` and `''` pauses. While
   * paused, nothing sets the alarm.
   */
  paused?: boolean | string | number | null;
}

/** The fields of Cloudflare's version metadata binding that the breaker keeps. */
export interface SchedulerVersion {
  id: string;
  tag: string;
  timestamp: string;
}

/** A recorded breaker trip: when, and under which version (`null` with no version option). */
export interface BreakerTrip {
  at: number;
  version: SchedulerVersion | null;
}

/** A task that ran out of attempts. */
export interface FailedTaskStatus {
  task: string;
  /** `undefined` for an object-wide task. */
  ref: string | undefined;
  failedAt: number;
}

/** A task whose last try failed, or is running now, and which waits for its next one. */
export interface RetryingTaskStatus {
  task: string;
  /** `undefined` for an object-wide task. */
  ref: string | undefined;
  /** How often the task was tried. */
  attempts: number;
  /** When its next try is due, in Unix milliseconds. */
  dueAt: number;
}

/** What `status()` reads. */
export interface SchedulerStatus {
  nextAlarm: number | null;
  paused: boolean;
  trip: BreakerTrip | null;
  /** The failed tasks, counted up to 1,000: a value of 1,000 means 1,000 or more. */
  failedTaskCount: number;
  /** The oldest 100 failed tasks. */
  failedTasks: FailedTaskStatus[];
  /** The tasks being retried, soonest first, up to 100 of those among the 1,000 armed tasks due soonest. */
  retryingTasks: RetryingTaskStatus[];
}

/** Where and when a task runs once. */
export interface ScheduleOnce {
  /** The row the task is for; left out for an object-wide task. */
  ref?: string;
  /** Unix time in milliseconds. */
  at: number;
  cron?: never;
}

/** Where a task repeats, and on which expression. */
export interface ScheduleRepeating {
  /** The row the task is for; left out for an object-wide task. */
  ref?: string;
  /**
   * A five-field UTC cron expression (minute hour day-of-month month day-of-week). A field written `H` takes a value
   * of its own per object, task and ref.
   */
  cron: string;
  at?: never;
}

/** When a task runs: once at `at`, or on `cron`, never both. */
export type ScheduleWhen = ScheduleOnce | ScheduleRepeating;

/** A task as `readTask()` reads it. */
export interface ScheduledTask {
  /** The task's cron expression; `null` for a task that runs once. */
  cron: string | null;
  /** When it runs next, in Unix milliseconds; `null` for a task that failed and has no next run. */
  dueAt: number | null;
  /** How often the task was tried: 0 for one that waits for its first try, or that was scheduled again since. */
  attempts: number;
}

/** Which task row a call means. */
export interface TaskTarget {
  ref?: string;
}

/** The scheduler an object creates once, in its constructor. `Name` is the union of its task names. */
export interface Scheduler<Name extends string> {
  /**
   * Schedules `name` for `ref`, once at `at` or repeating on `cron`, replacing any task already scheduled under the
   * same name and ref.
   */
  scheduleTask(name: Name, when: ScheduleWhen): Promise<void>;
  /** Removes the task scheduled under `name` and `ref`, if there is one. */
  cancelTask(name: Name, target?: TaskTarget): Promise<void>;
  /** Reads the task scheduled under `name` and `ref`: `null` when there is none. Creates nothing. */
  readTask(name: Name, target?: TaskTarget): Promise<ScheduledTask | null>;
  /** The object's `alarm()` handler delegates here. Never throws. */
  alarm(): Promise<void>;
  /**
   * Awaited once in the object's constructor, inside `blockConcurrencyWhile`, after its migrations. Clears a trip from
   * another version and resolves to whether it marked the alarm's re-arm for the next call. Never throws.
   */
  start(): Promise<boolean>;
  /** Whether a re-arm is marked. Read-only and synchronous. */
  readonly rearmPending: boolean;
  /**
   * Every entry point but `alarm()` calls this first. Clears the mark before its first `await`, performs the re-arm,
   * and resolves to whether it found the mark. Never throws.
   */
  rearmIfPending(): Promise<boolean>;
  /** Reads the alarm, the failed tasks, the tasks being retried, the pause and the trip. Writes nothing. */
  status(): Promise<SchedulerStatus>;
  /** Clears a trip whose cause was data, and re-arms as the guard allows. */
  resetBreaker(): Promise<void>;
}
