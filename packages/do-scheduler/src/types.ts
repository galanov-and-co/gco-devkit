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
  /** Runs once after the last attempt fails. The row was already marked failed, ahead of that attempt. */
  giveUp?(task: TaskRun & { error: unknown }): Promise<void> | void;
}

/** Every task an object can schedule, by name. */
export type TaskMap = Record<string, TaskDefinition>;

export interface SchedulerOptions {
  /**
   * The breaker's limit on alarm wakes in an hour. Accepted and validated here; this version of the package
   * does not enforce it yet (README, "Not in this version").
   */
  maxWakesPerHour?: number;
}

/** Where and when a task runs once. */
export interface ScheduleOnce {
  /** The row the task is for; left out for an object-wide task. */
  ref?: string;
  /** Unix time in milliseconds. */
  at: number;
}

/** Which task row a call means. */
export interface TaskTarget {
  ref?: string;
}

/** The scheduler an object creates once, in its constructor. `Name` is the union of its task names. */
export interface Scheduler<Name extends string> {
  /** Schedules `name` for `ref` at `at`, replacing any task already scheduled under the same name and ref. */
  schedule(name: Name, when: ScheduleOnce): Promise<void>;
  /** Removes the task scheduled under `name` and `ref`, if there is one. */
  cancel(name: Name, target?: TaskTarget): Promise<void>;
  /** The object's `alarm()` handler delegates here. Never throws. */
  alarm(): Promise<void>;
}
