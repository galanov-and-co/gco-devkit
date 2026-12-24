import {
  createScheduler,
  type ScheduledTask,
  type Scheduler,
  type SchedulerStatus,
  type ScheduleWhen,
  type TaskDefinition,
  type TaskRun,
  type TaskTarget,
} from '@galanov-and-co/do-scheduler';
import { log } from '@galanov-and-co/workers-logging';
import { DurableObject } from 'cloudflare:workers';
import { drizzle, type DrizzleSqliteDODatabase } from 'drizzle-orm/durable-sqlite';
import { migrate } from 'drizzle-orm/durable-sqlite/migrator';

import type { Env } from '#/env.js';

/**
 * The lifecycle every Durable Object class of this host shares: each class module extends `ObjectShell`, passing its
 * name, its migrations and its scheduled tasks. An object is not set up until `createObject()` has created its schema
 * and run the product's setup; any other call on it writes nothing and returns `NotSetUp`. While the create runs the
 * object is creating (`isCreating()`): the setup may call the shell's helpers and storage, but not the class's methods.
 * Its start, in the constructor, brings a set-up object's schema to the newest migration, then starts its scheduler.
 * `eraseObject()` deletes everything it holds, for good in a class that sets `eraseForGood`; `restoreObject()` takes
 * its storage back to an earlier point; and `objectStatus()` reports its versions, its bookmarks and its scheduler.
 * `atomically()` keeps the writes of several modules all or nothing.
 *
 * The scheduler (`@galanov-and-co/do-scheduler`) is the object's one alarm owner: the shell's `alarm()` delegates to
 * it, and the shell itself sets the alarm only to wake an object it restores. A class that declares its own `alarm()`
 * fails its constructor, and one with a class field named `alarm` fails its start. A class schedules and reads its
 * tasks through this file's `scheduleTask()`, `cancelTask()` and `readTask()`, never through the object, so no RPC
 * caller reaches them.
 */

/** A class's migrations, as drizzle-kit's `migrations.js` in `drizzle/<Class>/` exports them. */
export type ClassMigrations = Parameters<typeof migrate>[1];

/**
 * A scheduled task of a class: its handler and retry policy, as do-scheduler's `TaskDefinition`, each handler given
 * the object it runs for, since a `super()` argument cannot use `this`.
 */
export interface ObjectTask<Self> {
  /** Runs when the task is due. A throw or rejection is a failed attempt. */
  run(object: Self, task: TaskRun): Promise<void> | void;
  /** How many attempts the task gets before it gives up; 3 when left out. */
  readonly attempts?: number;
  /** Runs after the last attempt fails, best effort. */
  giveUp?(object: Self, task: TaskRun & { error: unknown }): Promise<void> | void;
}

/** What every class passes the shell. */
interface ShellOptionsBase<Self> {
  /** The class's name, as `src/worker.generated.ts` lists it; the scheduler names it in a trip event. */
  readonly name: string;
  readonly migrations: ClassMigrations;
  /**
   * The breaker's limit on alarm wakes in an hour; do-scheduler's default, 1,000, when left out. A class whose correct
   * work outgrew it deploys a higher one, and that deploy clears its trips.
   */
  readonly maxWakesPerHour?: number;
  /**
   * The product's setup, run once by `createObject()` after the schema exists, given the object; it may write, call
   * out and `scheduleTask()` on it. It may call the shell's helpers and storage, but not the class's methods: until it
   * returns they return `NotSetUp`.
   */
  readonly setup?: (object: Self) => Promise<void> | void;
  /**
   * Deletes what the object made outside itself, given the object. The shell's erase runs it first, for
   * `eraseObject()` and when the setup throws, so it must accept data that was never created.
   */
  readonly deleteExternal?: (object: Self) => Promise<void> | void;
  /**
   * The class's own values for `objectStatus()`, which lists them under `own`: what a sweep of the class reads. A class
   * cannot declare `objectStatus()` itself.
   */
  readonly status?: (object: Self) => Promise<OwnStatus> | OwnStatus;
  /**
   * Whether an erased object stays erased: every later call then returns `Gone`, `createObject()` included. Left out,
   * an erased object can be created again. A name that will be used again needs it left out.
   */
  readonly eraseForGood?: boolean;
}

/**
 * What a class passes the shell: its name, migrations and hooks, and its scheduled tasks by name. `Name` is the union
 * of its task names, as the class's `ObjectShell<Name, Self>` declares it: with none, `tasks` may be left out.
 */
export type ObjectShellOptions<
  Name extends string = never,
  Self = unknown,
> = ShellOptionsBase<Self> &
  ([Name] extends [never]
    ? { readonly tasks?: Readonly<Record<string, never>> }
    : { readonly tasks: Readonly<Record<Name, ObjectTask<Self>>> });

/** The result of a call on an object that is not set up: it wrote nothing. */
export interface NotSetUp {
  readonly notSetUp: true;
  /** The method called. */
  readonly method: string;
}

/** Whether `value` is the result of a call on an object not set up. */
export function isNotSetUp(value: unknown): value is NotSetUp {
  return (
    typeof value === 'object' && value !== null && (value as Partial<NotSetUp>).notSetUp === true
  );
}

/** The result of a call on an object erased for good (`eraseForGood`): it did nothing, and no later call will. */
export interface Gone {
  readonly gone: true;
  /** The method called. */
  readonly method: string;
}

/** Whether `value` is the result of a call on an object erased for good. */
export function isGone(value: unknown): value is Gone {
  return typeof value === 'object' && value !== null && (value as Partial<Gone>).gone === true;
}

/** The values a class adds to its objects' status, by name. */
export type OwnStatus = Readonly<Record<string, string | number | boolean | null>>;

/** A point in the object's history, recorded just before a migration ran on it. */
export interface MigrationBookmark {
  /** Cloudflare's point-in-time bookmark, which `restoreObject()` takes for 30 days. */
  readonly bookmark: string;
  /** When it was recorded, in Unix ms. */
  readonly at: number;
  /** The tag of the first migration about to run. */
  readonly migration: string;
}

/**
 * The point `restoreObject()` goes back to: a bookmark, which is exact, or a time in Unix ms within the last 30 days,
 * which lands earlier than the time given.
 */
export type RestorePoint =
  | { readonly bookmark: string; readonly time?: undefined }
  | { readonly time: number; readonly bookmark?: undefined };

/** `restoreObject()`'s answer once the restore is set. */
export interface Restored {
  /** The bookmark the object goes back to: for a time, the one Cloudflare gave. */
  readonly bookmark: string;
  /** The bookmark that undoes the restore, given to another `restoreObject()`. */
  readonly undoBookmark: string;
}

/**
 * `objectStatus()`'s answer: the schema version, the recent bookmarks, the running version, the class's own values, and
 * the scheduler's status (the next alarm, the pause, a trip with its recorded version, the failed tasks and the tasks
 * being retried) in the shape do-scheduler's `logSweepSummary` takes.
 */
export interface ObjectStatus extends SchedulerStatus {
  /** The newest migration applied: its journal `when` and tag, or null when the class has none. */
  readonly schema: { readonly when: number; readonly tag: string | null } | null;
  /** The bookmarks recorded before the last migrations, newest first, at most 5. */
  readonly bookmarks: readonly MigrationBookmark[];
  /** The version of the code the object runs, which can be older than the last deploy's; null when it is not bound. */
  readonly version: WorkerVersionMetadata | null;
  /** The values of the class's `status` hook; empty with none. */
  readonly own: OwnStatus;
}

/** A class declared a `get` or `set` accessor, an entry point the guard cannot wrap: declare a method instead. */
export class AccessorOnObjectClassError extends Error {
  constructor(className: string, property: string) {
    super(`${className}.${property} is an accessor; a Durable Object class declares methods only`);
    this.name = 'AccessorOnObjectClassError';
  }
}

/**
 * A class declared its own `alarm()`, as a method or a class field: the scheduler is the object's one alarm owner, so
 * the shell's `alarm()` is the only one. A method fails the class's constructor; a field, set only once `super()`
 * returns, fails the object's start, so every call and every wake on the object rejects.
 */
export class AlarmOnObjectClassError extends Error {
  constructor(className: string) {
    super(`${className}.alarm is declared; the scheduler owns the alarm: schedule a task instead`);
    this.name = 'AlarmOnObjectClassError';
  }
}

/** `restoreObject()` was given no point it can go back to; nothing was set. */
export class RestorePointError extends Error {
  constructor(problem: string) {
    super(`restoreObject() takes a bookmark, or a time in the last 30 days: ${problem}`);
    this.name = 'RestorePointError';
  }
}

/**
 * The object is being restored, so the call did nothing. The caller retries it, on a new stub, once the object has
 * restarted: about a second after the restore was set. Cloudflare does not retry an error our own code throws. `fetch`
 * answers 503 instead.
 *
 * A caller in another Worker recognises it by `retryable`, never by `name`: before compatibility date 2026-04-21 the
 * name arrives as `Error`.
 */
export class ObjectRestoringError extends Error {
  readonly retryable = true;

  constructor(method: string) {
    super(
      `${method}() did nothing: the object is being restored; retry on a new stub in a few seconds`,
    );
    this.name = 'ObjectRestoringError';
  }
}

/** Cloudflare's spend limit stopped Durable Objects for this account ("Exceeded the account's spending cap…"). */
export class SpendLimitError extends Error {
  constructor(cause: Error) {
    super(`Durable Objects stopped by the account's spend limit: ${cause.message}`, { cause });
    this.name = 'SpendLimitError';
  }
}

/**
 * Test hooks: the start calls `onStart` as its last statement, with whether the scheduler's start marked the alarm's
 * re-arm for the next call, and `upgradeSchema()` calls `onMigration` for each migration it applied. Shipped empty; no
 * production code assigns them.
 */
export const shellHooks: {
  onStart?(className: string, pending: boolean): void;
  onMigration?(className: string, tag: string): void;
} = {};

/** Marks a guard wrapper, so a test can read which names a prototype has wrapped. */
export const GUARDED = Symbol('guarded');

/** The storage key of the set-up mark. */
const SET_UP_KEY = '__object_set_up';

/** The storage key of the mark an erase for good leaves. */
const ERASED_KEY = '__object_erased';

/** The storage key of the bookmarks recorded before migrations, newest first, and how many it holds. */
const BOOKMARKS_KEY = '__object_bookmarks';
const BOOKMARKS_KEPT = 5;

/** How far back Cloudflare keeps an object's history. */
const HISTORY_MS = 30 * 86_400_000;

/** How long the restored object's restart waits, so that `restoreObject()`'s answer has left it. */
const RESTART_DELAY_MS = 1_000;

/**
 * When the alarm that wakes a restored object is due: past its restart, with 4 s for the restore call. If a slower call
 * lets it fire before the restart, `alarm()` sets it again.
 */
const RESTORED_WAKE_MS = RESTART_DELAY_MS + 4_000;

/** Each instance's state, read by the wrapper and this file's functions; never an instance field, which RPC refuses. */
interface ShellState {
  readonly name: string;
  readonly migrations: ClassMigrations;
  readonly options: ShellOptionsBase<unknown>;
  /** The object, which the hooks and the task handlers are given. */
  readonly object: unknown;
  readonly ctx: DurableObjectState;
  readonly db: DrizzleSqliteDODatabase;
  /** The object's scheduler; the erase helper replaces it with a fresh one. */
  scheduler: Scheduler<string>;
  /** Creates a scheduler for the object from its class's tasks and options. */
  readonly newScheduler: () => Scheduler<string>;
  setUp: boolean;
  /** Whether the object was erased for good. */
  gone: boolean;
  /** The `createObject()` in flight, which a concurrent one, an erase for good and an alarm await. */
  creating?: Promise<void>;
  /** The `eraseObject()` in flight, which a concurrent create, a second erase for good and an alarm await. */
  erasing?: Promise<void>;
  /** The `restoreObject()` in flight, set until the object restarts unless it failed; every other call is refused. */
  restoring?: Promise<Restored>;
}

const states = new WeakMap<object, ShellState>();

/** The prototypes already wrapped. */
const wrapped = new WeakSet<object>();

/** The names the wrapper skips on every prototype. */
const UNWRAPPED = new Set<PropertyKey>(['constructor']);

/** The shell's own `alarm()` checks the guard itself and is never wrapped; a class's own `alarm()` is refused. */
const SHELL_ALARM = 'alarm';

/** The methods that pass the guard on an object not set up; `ERASE` too in a class that erases for good. */
const ON_NOT_SET_UP = new Set(['createObject', 'restoreObject']);

/** The method that passes the guard on an object erased for good. */
const ERASE = 'eraseObject';

/**
 * The type-only key of the class's task names, which `scheduleTask()`, `cancelTask()` and `readTask()` read from its
 * type.
 */
declare const TASK_NAMES: unique symbol;

/**
 * The shell every class extends. `Name` is the union of the class's task names and `Self` the class, which its task
 * handlers and hooks are given: `class Room extends ObjectShell<'expire', Room>`. A class with no tasks extends
 * `ObjectShell`, or `ObjectShell<never, Room>` when it passes hooks, which are otherwise given `unknown`.
 */
export class ObjectShell<Name extends string = never, Self = unknown> extends DurableObject<Env> {
  /**
   * The class's task names, for the types of `scheduleTask()`, `cancelTask()` and `readTask()` alone: no such property
   * exists.
   */
  declare readonly [TASK_NAMES]?: Name;

  /** The class's Drizzle database. */
  protected readonly db: DrizzleSqliteDODatabase;

  constructor(ctx: DurableObjectState, env: Env, options: ObjectShellOptions<Name, Self>) {
    super(ctx, env);
    guardPrototypes(this);
    this.db = drizzle(ctx.storage);
    const tasks: Readonly<Record<string, ObjectTask<Self>>> = options.tasks ?? {};
    const newScheduler = (): Scheduler<string> =>
      createScheduler(ctx, boundTasks(this as unknown as Self, tasks), {
        className: options.name,
        // From this constructor's own `env`, read on each start, never from a copy validated once.
        version: env.CF_VERSION_METADATA,
        paused: env.SCHEDULER_PAUSED,
        maxWakesPerHour: options.maxWakesPerHour,
      });
    states.set(this, {
      name: options.name,
      migrations: options.migrations,
      options: options as ShellOptionsBase<unknown>,
      object: this,
      ctx,
      db: this.db,
      scheduler: newScheduler(),
      newScheduler,
      setUp: false,
      gone: false,
    });
    void ctx
      .blockConcurrencyWhile(async () => {
        // A class field is set once `super()` returns, after this constructor: one named `alarm` is seen a turn later.
        await Promise.resolve();
        if (Object.hasOwn(this, SHELL_ALARM)) {
          throw new AlarmOnObjectClassError(this.constructor.name);
        }
        const state = stateOf(this);
        readMarks(state, ctx);
        let pending = false;
        if (state.setUp) {
          await upgradeSchema(this, ctx);
          pending = await state.scheduler.start();
        }
        shellHooks.onStart?.(state.name, pending);
      })
      .catch(() => {
        // A failed start resets the object and rejects the call or wake waiting on it, so the next one starts it again;
        // `upgradeSchema()` logged its failure, and the refusal of a field `alarm` names the class.
      });
  }

  /**
   * Sets the object up: creates its schema, runs the product's setup, then marks it set up. On an object already set
   * up it does nothing; a call while another is in flight awaits that one, and a call during an erase sets the object
   * up after it, unless that erase is for good. Until it returns, other calls return `NotSetUp`. If the setup throws,
   * the object is cleared and stays not set up, and the error is rethrown.
   */
  async createObject(): Promise<NotSetUp | Gone | undefined> {
    const state = stateOf(this);
    await state.erasing?.catch(() => undefined);
    if (state.gone) return gone('createObject');
    if (state.setUp) return undefined;
    state.creating ??= setUpObject(state, this.ctx).finally(() => {
      state.creating = undefined;
    });
    await state.creating;
    return undefined;
  }

  /**
   * Deletes what the object made outside itself, its alarm and all its storage; it is then not set up. From its start
   * other calls return `NotSetUp`, and a `createObject()` waits for it. If a delete throws, the object stays set up.
   *
   * In a class with `eraseForGood` the object then returns `Gone` to every call but this one, which does nothing more.
   * There it also takes an object not set up, waiting for a create in flight, so an erase can be repeated and a create
   * that comes late finds `Gone`.
   */
  async eraseObject(): Promise<void> {
    const state = stateOf(this);
    if (state.gone) return;
    state.erasing ??= eraseSetUp(state, this.ctx).finally(() => {
      state.erasing = undefined;
    });
    return state.erasing;
  }

  /**
   * Takes the object's whole storage back to `point`, then restarts the object, which starts from that state: its
   * migrations since then run again. From its start every other call throws `ObjectRestoringError`; what a method
   * already running writes until the restart is lost with the rest. If Cloudflare refuses the point, the object answers
   * as before and the error is rethrown. The answer, also logged, holds the bookmark the object goes back to and the
   * one that undoes the restore.
   *
   * A bookmark is exact; a time lands earlier than the one given: 5 seconds to 2 minutes earlier, as measured on one
   * object. So after a time check the object's state: if writes are missing, undo the restore and ask for a later time.
   *
   * The restored object wakes about 5 seconds after the call, with no other call, and goes on with the scheduled tasks
   * and the alarm of that point: a task overdue by then runs at that wake. Tasks that ran since the point run again,
   * and so do their outside effects; a pause does not hold them. An undo wakes the object even with no task due, and
   * that wake then only sets the next task's alarm.
   *
   * An object not set up takes a bookmark only, so a restore to before it was created can be undone. During a create or
   * an erase it returns `NotSetUp`. What the object made outside itself is not restored.
   */
  async restoreObject(point: RestorePoint): Promise<Restored | NotSetUp | Gone> {
    const state = stateOf(this);
    checkRestorePoint(point);
    const busy = state.creating !== undefined || state.erasing !== undefined;
    if (busy || (!state.setUp && point.bookmark === undefined)) return notSetUp('restoreObject');
    state.restoring = setRestore(state, this.ctx, point).catch((error: unknown) => {
      state.restoring = undefined;
      throw error;
    });
    return state.restoring;
  }

  /**
   * The object's schema version, bookmarks, running version, own values and scheduler status, in the shape
   * do-scheduler's `logSweepSummary` takes. It writes nothing; as the first call after a start it performs the start's
   * pending re-arm, as every call does.
   */
  async objectStatus(): Promise<ObjectStatus> {
    const state = stateOf(this);
    const when = lastApplied(this.ctx);
    const entry = state.migrations.journal.entries.find((e) => e.when === when);
    const schema = when === undefined ? null : { when, tag: entry?.tag ?? null };
    return {
      ...(await state.scheduler.status()),
      schema,
      bookmarks: bookmarksOf(this.ctx),
      version: this.env.CF_VERSION_METADATA ?? null,
      own: (await state.options.status?.(this)) ?? {},
    };
  }

  /**
   * Clears a breaker trip whose cause was data, not code, and re-arms the alarm as the guard allows; a loop still
   * broken trips again. A deploy of another version clears a trip whose cause was code.
   */
  async resetSchedulerBreaker(): Promise<void> {
    await stateOf(this).scheduler.resetBreaker();
  }

  /**
   * Delegates to the scheduler, the object's one alarm owner. An alarm first awaits the erase, the create or the
   * restore in flight: on an object then not set up it does nothing and leaves no alarm; after an erase or a restore
   * that failed, the scheduler runs the wake. One that comes once a restore is set runs no task. Either way, with a
   * restore set at its end it sets the alarm that wakes the restored object again: this wake was that alarm, or its run
   * replaced it.
   */
  async alarm(): Promise<void> {
    const state = stateOf(this);
    await state.erasing?.catch(() => undefined);
    await state.creating?.catch(() => undefined);
    if (!(await restoreIsSet(state)) && state.setUp) await state.scheduler.alarm();
    if (await restoreIsSet(state)) await setWakeAlarm(this.ctx.storage);
  }
}

function stateOf(instance: object): ShellState {
  return states.get(instance)!;
}

/** The class's tasks as do-scheduler's, each handler given the object. */
function boundTasks<Self>(
  object: Self,
  tasks: Readonly<Record<string, ObjectTask<Self>>>,
): Record<string, TaskDefinition> {
  return Object.fromEntries(
    Object.entries(tasks).map(([name, task]) => {
      const definition: TaskDefinition = { run: (run) => task.run(object, run) };
      if (task.attempts !== undefined) definition.attempts = task.attempts;
      const giveUp = task.giveUp?.bind(task);
      if (giveUp !== undefined) definition.giveUp = (run) => giveUp(object, run);
      return [name, definition];
    }),
  );
}

/**
 * Schedules the class's task `name` on `object`, as do-scheduler's `scheduleTask()`: once at `at`, or on `cron`, for
 * `ref`. On an object neither set up nor creating it writes nothing and returns `NotSetUp`; a setup may call it. During
 * a restore it throws `ObjectRestoringError`. While the breaker is tripped it writes the row and arms nothing. A module
 * function, not a member of the object, so no RPC caller reaches it.
 */
export async function scheduleTask<Name extends string>(
  object: ObjectShell<Name, never>,
  name: NoInfer<Name>,
  when: ScheduleWhen,
): Promise<NotSetUp | undefined> {
  const state = stateOf(object);
  if (state.restoring !== undefined) throw new ObjectRestoringError('scheduleTask');
  if (!state.setUp && !isCreating(object)) return notSetUp('scheduleTask');
  await state.scheduler.scheduleTask(name, when);
  return undefined;
}

/**
 * Removes the class's task `name` for `target.ref` from `object`, if there is one, as do-scheduler's `cancelTask()`.
 * During a restore it throws `ObjectRestoringError`: the restore would undo it, and its re-arm could replace the alarm
 * that wakes the restored object.
 */
export async function cancelTask<Name extends string>(
  object: ObjectShell<Name, never>,
  name: NoInfer<Name>,
  target?: TaskTarget,
): Promise<void> {
  const state = stateOf(object);
  if (state.restoring !== undefined) throw new ObjectRestoringError('cancelTask');
  await state.scheduler.cancelTask(name, target);
}

/**
 * Reads the class's task `name` for `target.ref` on `object`, as do-scheduler's `readTask()`: its `cron`, its next
 * `dueAt` and how often it was tried, or `null` when there is none. It writes nothing. A module function, not a member
 * of the object, so no RPC caller reaches it.
 */
export function readTask<Name extends string>(
  object: ObjectShell<Name, never>,
  name: NoInfer<Name>,
  target?: TaskTarget,
): Promise<ScheduledTask | null> {
  return stateOf(object).scheduler.readTask(name, target);
}

/**
 * Whether `object`'s `createObject()` is running: its setup has not returned. A module function, not a member of the
 * object, so RPC cannot reach it; the shell's own helpers read it to accept a call the setup makes.
 */
export function isCreating(object: object): boolean {
  const state = stateOf(object);
  return state.creating !== undefined && !state.setUp;
}

/** The type-only mark of an open block's handle. */
declare const ATOMIC: unique symbol;

/**
 * The handle of an open `atomically()` block, which a repository function takes in place of the object's `db` and a
 * facade that writes passes on. Every write made while the block is open is part of it, one through the object's `db`
 * too, so a write to keep when the block is undone goes after the block.
 */
export type AtomicDb = DrizzleSqliteDODatabase & { readonly [ATOMIC]: true };

/**
 * Runs `fn` as one block on `object`: every write in it is kept, the tasks it schedules and the alarm included, or,
 * when it throws, none is and the error is rethrown. When `undoIf` says yes to `fn`'s result the writes are undone
 * too, and the result is still returned: for a library that answers an error in place of throwing it.
 *
 * A block opened inside another is part of it. Its throw undoes both, unless the outer one catches it, which undoes the
 * inner one alone; so does its `undoIf`.
 *
 * The object's other calls wait until the block ends, and one open for 30 seconds restarts the object. So never call
 * out in a block: schedule a task in it, which runs once the block is kept. During a restore it throws
 * `ObjectRestoringError`. A module function, not a member of the object, so no RPC caller reaches it.
 */
export async function atomically<Result>(
  object: object,
  fn: (tx: AtomicDb) => Promise<Result> | Result,
  options: { readonly undoIf?: (result: Result) => boolean } = {},
): Promise<Result> {
  const { ctx, db, restoring } = stateOf(object);
  if (restoring !== undefined) throw new ObjectRestoringError('atomically');
  let refused: { readonly result: Result } | undefined;
  try {
    return await ctx.storage.transaction(async () => {
      const result = await fn(db as AtomicDb);
      if (options.undoIf?.(result) === true) {
        refused = { result };
        throw new Error('undoIf refused the result');
      }
      return result;
    });
  } catch (error) {
    if (refused !== undefined) return refused.result;
    throw error;
  }
}

/**
 * The object's bookmark now, to save before a restore: `restoreObject()` goes back to it. Cloudflare keeps no history
 * in local development, where this throws. A module function, not a member of the object, so no RPC caller reaches it.
 */
export async function currentBookmark(object: object): Promise<string> {
  return stateOf(object).ctx.storage.getCurrentBookmark();
}

/** Creates the schema, runs the setup and writes the mark; on a failure erases the object and throws the error. */
async function setUpObject(state: ShellState, ctx: DurableObjectState): Promise<void> {
  try {
    await createSchema(state, ctx);
    await state.options.setup?.(state.object);
    ctx.storage.kv.put(SET_UP_KEY, true);
  } catch (error) {
    const failure = typed(state, error);
    const deleteError = await erase(state, ctx, { carryOn: true });
    if (deleteError !== undefined) {
      log.error('object_delete_external_failed', {
        className: state.name,
        objectId: ctx.id.toString(),
        error: deleteError instanceof Error ? deleteError.message : JSON.stringify(deleteError),
      });
      if (failure instanceof Error && failure.cause === undefined) failure.cause = deleteError;
    }
    throw failure;
  }
  state.setUp = true;
}

/**
 * `eraseObject()`'s work: refuses other calls from its start, and on a failure leaves the object as its storage says.
 * Only an erase for good comes here on an object not set up, or during its create.
 */
async function eraseSetUp(state: ShellState, ctx: DurableObjectState): Promise<void> {
  await state.creating?.catch(() => undefined);
  const external = state.setUp;
  state.setUp = false;
  try {
    await erase(state, ctx, { external, forGood: state.options.eraseForGood });
  } catch (error) {
    readMarks(state, ctx);
    throw error;
  }
}

/** Reads from storage whether the object is set up, and whether it was erased for good. */
function readMarks(state: ShellState, ctx: DurableObjectState): void {
  state.gone = ctx.storage.kv.get(ERASED_KEY) === true;
  state.setUp = ctx.storage.kv.get(SET_UP_KEY) === true;
}

/** Throws unless `point` is a bookmark, or a time in the history Cloudflare keeps, and not both. */
function checkRestorePoint(point: RestorePoint): void {
  // The caller may be another Worker, whose types this one cannot see.
  const { bookmark, time } = point as { bookmark?: unknown; time?: unknown };
  if ((bookmark === undefined) === (time === undefined)) {
    throw new RestorePointError('give one of the two');
  }
  if (time === undefined) {
    if (typeof bookmark !== 'string' || bookmark === '') {
      throw new RestorePointError('the bookmark must be a non-empty string');
    }
    return;
  }
  const age = typeof time === 'number' ? Date.now() - time : Number.NaN;
  if (!(age >= 0 && age <= HISTORY_MS)) throw new RestorePointError('the time is not in them');
}

/** Whether a restore is set, once the one in flight, if any, has been taken or refused. */
async function restoreIsSet(state: ShellState): Promise<boolean> {
  await state.restoring?.catch(() => undefined);
  return state.restoring !== undefined;
}

/**
 * Sets the alarm that wakes a restored object, and returns its time once storage has confirmed it. A restore brings
 * back the alarm's time in storage, but nothing that fires it: an alarm that had fired or been deleted since the point
 * would never fire. At this alarm's time Cloudflare starts the object, reads the restored alarm and fires it when due.
 */
async function setWakeAlarm(storage: DurableObjectStorage): Promise<number> {
  const at = Date.now() + RESTORED_WAKE_MS;
  await putAlarm(storage, at);
  await storage.sync();
  return at;
}

/** Sets the alarm, or deletes it for `null`: for a restore alone, since every other alarm is the scheduler's. */
async function putAlarm(storage: DurableObjectStorage, at: number | null): Promise<void> {
  // eslint-disable-next-line local/no-set-alarm -- wakes the restored object, whose tasks this one cannot read
  await (at === null ? storage.deleteAlarm() : storage.setAlarm(at));
}

/**
 * `restoreObject()`'s work: sets the alarm that wakes the restored object, then the restore for the next start, and
 * restarts the object once the answer has left. If Cloudflare refuses the restore, the object gets its own alarm back,
 * unless a wake's end has set it since.
 */
async function setRestore(
  state: ShellState,
  ctx: DurableObjectState,
  point: RestorePoint,
): Promise<Restored> {
  const { storage } = ctx;
  const bookmark = point.bookmark ?? (await storage.getBookmarkForTime(point.time));
  const ownAlarm = await storage.getAlarm();
  const wakeAt = await setWakeAlarm(storage);
  let undoBookmark: string;
  try {
    undoBookmark = await storage.onNextSessionRestoreBookmark(bookmark);
  } catch (error) {
    if ((await storage.getAlarm()) === wakeAt) await putAlarm(storage, ownAlarm);
    throw error;
  }
  log.warn('object_restore', { ...identity(state, ctx), bookmark, undoBookmark });
  // keep-awake: one short wait, which the restart ends
  setTimeout(() => ctx.abort('restoreObject() restarts the object'), RESTART_DELAY_MS);
  return { bookmark, undoBookmark };
}

/**
 * The shell's one erase, and its only `deleteAll()`: the product's external delete, then the alarm and all storage,
 * then a fresh scheduler, which keeps none of the old one's table state or alarm time; the object is then not set up.
 * A failing external delete stops it, or with `carryOn` is returned once the rest ran. `external: false` leaves the
 * external delete out, and `forGood` leaves the erased mark.
 */
async function erase(
  state: ShellState,
  ctx: DurableObjectState,
  {
    external = true,
    carryOn,
    forGood,
  }: { external?: boolean; carryOn?: boolean; forGood?: boolean },
): Promise<unknown> {
  let deleteError: unknown;
  try {
    if (external) await state.options.deleteExternal?.(state.object);
  } catch (error) {
    if (!carryOn) throw error;
    deleteError = error;
  }
  await ctx.storage.deleteAlarm();
  const deleted = ctx.storage.deleteAll();
  if (forGood === true) {
    // With no `await` since `deleteAll()`, storage keeps the two together: a crash leaves both or neither.
    ctx.storage.kv.put(ERASED_KEY, true);
    state.gone = true;
  }
  await deleted;
  state.scheduler = state.newScheduler();
  state.setUp = false;
  return deleteError;
}

function notSetUp(method: string): NotSetUp {
  return { notSetUp: true, method };
}

function gone(method: string): Gone {
  return { gone: true, method };
}

/**
 * Walks the instance's prototype chain from its class down to, not including, `DurableObject.prototype`: first refuses
 * any accessor on any prototype and an `alarm()` a class declares, then wraps each prototype once.
 */
function guardPrototypes(instance: object): void {
  const chain: object[] = [];
  for (
    let proto = Object.getPrototypeOf(instance) as object | null;
    proto !== null && proto !== DurableObject.prototype;
    proto = Object.getPrototypeOf(proto) as object | null
  ) {
    chain.push(proto);
  }
  const className = instance.constructor.name;
  for (const proto of chain) {
    for (const key of Reflect.ownKeys(proto)) {
      const descriptor = Object.getOwnPropertyDescriptor(proto, key)!;
      if (descriptor.get !== undefined || descriptor.set !== undefined) {
        throw new AccessorOnObjectClassError(className, String(key));
      }
      if (key === SHELL_ALARM && proto !== ObjectShell.prototype) {
        throw new AlarmOnObjectClassError(className);
      }
    }
  }
  for (const proto of chain) {
    if (wrapped.has(proto)) continue;
    wrapped.add(proto);
    for (const key of Reflect.ownKeys(proto)) {
      if (UNWRAPPED.has(key) || key === SHELL_ALARM) continue;
      const descriptor = Object.getOwnPropertyDescriptor(proto, key)!;
      if (typeof descriptor.value !== 'function') continue;
      Object.defineProperty(proto, key, {
        ...descriptor,
        value: guard(String(key), descriptor.value as Method),
      });
    }
  }
}

type Method = (this: object, ...args: unknown[]) => unknown;

/**
 * The wrapper: on an object not set up or erased for good, the typed result (a 404 or a 410 for `fetch`); during a
 * restore, `ObjectRestoringError` (a 503); otherwise, while the scheduler's start left the alarm's re-arm pending, the
 * re-arm and then the wrapper again, since a restore or an erase may have started meanwhile; with nothing pending, the
 * method, called directly. The re-arm clears its mark before its first await, so a method the call reaches inside itself
 * is called directly.
 */
function guard(name: string, method: Method): Method {
  const wrapper = function (this: object, ...args: unknown[]): unknown {
    const state = stateOf(this);
    if (state.gone && name !== ERASE) {
      return name === 'fetch' ? Response.json(gone(name), { status: 410 }) : gone(name);
    }
    if (state.restoring !== undefined) {
      const restoring = new ObjectRestoringError(name);
      if (name !== 'fetch') throw restoring;
      const headers = { 'retry-after': '2' };
      return Response.json({ restoring: true, method: name }, { status: 503, headers });
    }
    const accepted =
      state.setUp ||
      ON_NOT_SET_UP.has(name) ||
      (name === ERASE && state.options.eraseForGood === true);
    if (!accepted) {
      return name === 'fetch' ? Response.json(notSetUp(name), { status: 404 }) : notSetUp(name);
    }
    if (state.scheduler.rearmPending) {
      return state.scheduler.rearmIfPending().then(() => wrapper.apply(this, args));
    }
    return method.apply(this, args);
  };
  Object.defineProperty(wrapper, GUARDED, { value: true });
  return wrapper;
}

/** Runs every migration of the class on an object not set up. */
async function createSchema(state: ShellState, ctx: DurableObjectState): Promise<void> {
  await migrate(drizzle(ctx.storage), state.migrations);
}

/** The fields that name the object in a log line. */
function identity(
  state: ShellState,
  ctx: DurableObjectState,
): { className: string; objectId: string; objectName: string | undefined } {
  return { className: state.name, objectId: ctx.id.toString(), objectName: ctx.id.name };
}

/** The bookmarks recorded before migrations, newest first. */
function bookmarksOf(ctx: DurableObjectState): readonly MigrationBookmark[] {
  return ctx.storage.kv.get<readonly MigrationBookmark[]>(BOOKMARKS_KEY) ?? [];
}

/**
 * Records and logs Cloudflare's bookmark of the object as it is before `migration` runs, confirmed in storage before it
 * returns, since a failing migration rolls back and restarts the object. A migration tried again keeps the bookmark of
 * its first try. Without a bookmark, as in local development, it logs one line: a restore by time still works.
 */
async function recordBookmark(
  state: ShellState,
  ctx: DurableObjectState,
  migration: string,
): Promise<void> {
  const kept = bookmarksOf(ctx);
  if (kept[0]?.migration === migration) return;
  const at = Date.now();
  let bookmark: string;
  try {
    bookmark = await ctx.storage.getCurrentBookmark();
  } catch (error) {
    log.warn('object_bookmark_unavailable', {
      ...identity(state, ctx),
      migration,
      error: String(error),
    });
    return;
  }
  const recorded: MigrationBookmark = { bookmark, at, migration };
  ctx.storage.kv.put(BOOKMARKS_KEY, [recorded, ...kept].slice(0, BOOKMARKS_KEPT));
  await ctx.storage.sync();
  log.info('object_bookmark', { ...identity(state, ctx), ...recorded });
}

/**
 * Brings a set-up object's schema to the class's newest migration, once its bookmark is recorded: with no migrations
 * table nothing runs; a table with no row is older than any migration. A failure is logged, naming the object and the
 * migrations being applied, then rethrown; drizzle's migrator rolls them all back.
 */
async function upgradeSchema(instance: object, ctx: DurableObjectState): Promise<void> {
  const state = stateOf(instance);
  if (!hasMigrationsTable(ctx)) return;
  const last = lastApplied(ctx) ?? Number.NEGATIVE_INFINITY;
  const pending = state.migrations.journal.entries.filter((e) => e.when > last).map((e) => e.tag);
  if (pending[0] === undefined) return;
  await recordBookmark(state, ctx, pending[0]);
  try {
    await migrate(drizzle(ctx.storage), state.migrations);
  } catch (error) {
    log.error('object_schema_upgrade_failed', {
      ...identity(state, ctx),
      migrations: pending,
      error: String(error),
    });
    throw error;
  }
  for (const tag of pending) shellHooks.onMigration?.(state.name, tag);
}

function hasMigrationsTable(ctx: DurableObjectState): boolean {
  return (
    ctx.storage.sql
      .exec("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = '__drizzle_migrations'")
      .toArray().length > 0
  );
}

/** The greatest `created_at` in the migrations table, as the migrator reads it; undefined with no table or no row. */
function lastApplied(ctx: DurableObjectState): number | undefined {
  if (!hasMigrationsTable(ctx)) return undefined;
  const [row] = ctx.storage.sql
    .exec<{ created_at: number }>(
      'SELECT created_at FROM __drizzle_migrations ORDER BY created_at DESC LIMIT 1',
    )
    .toArray();
  return row === undefined ? undefined : Number(row.created_at);
}

/** A spend-limit error as `SpendLimitError`, logged; any other error as it is. */
function typed(state: ShellState, error: unknown): unknown {
  if (!(error instanceof Error && /spending cap/i.test(error.message))) return error;
  const spend = new SpendLimitError(error);
  log.error('object_spend_limit', { className: state.name, error: spend.message });
  return spend;
}
