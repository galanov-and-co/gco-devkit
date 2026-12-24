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
 * `eraseObject()` deletes everything it holds, and `objectStatus()` reports its schema version and its scheduler.
 *
 * The scheduler (`@galanov-and-co/do-scheduler`) is the object's one alarm owner: the shell's `alarm()` delegates to
 * it. A class that declares its own `alarm()` fails its constructor, and one with a class field named `alarm` fails
 * its start. A class schedules and reads its tasks through this
 * file's `scheduleTask()`, `cancelTask()` and `readTask()`, never through the object, so no RPC caller reaches them.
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

/**
 * `objectStatus()`'s answer: the schema version, and the scheduler's status (the next alarm, the pause, a trip with its
 * recorded version, and the failed tasks) in the shape do-scheduler's `logSweepSummary` takes.
 */
export interface ObjectStatus extends SchedulerStatus {
  /** The newest migration applied: its journal `when` and tag, or null when the class has none. */
  readonly schema: { readonly when: number; readonly tag: string | null } | null;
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

/** Each instance's state, read by the wrapper and this file's functions; never an instance field, which RPC refuses. */
interface ShellState {
  readonly name: string;
  readonly migrations: ClassMigrations;
  readonly options: ShellOptionsBase<unknown>;
  /** The object, which the hooks and the task handlers are given. */
  readonly object: unknown;
  /** The object's scheduler; the erase helper replaces it with a fresh one. */
  scheduler: Scheduler<string>;
  /** Creates a scheduler for the object from its class's tasks and options. */
  readonly newScheduler: () => Scheduler<string>;
  setUp: boolean;
  /** The `createObject()` in flight, which a concurrent one and an alarm await. */
  creating?: Promise<void>;
  /** The `eraseObject()` in flight, which a concurrent create and an alarm await. */
  erasing?: Promise<void>;
}

const states = new WeakMap<object, ShellState>();

/** The prototypes already wrapped. */
const wrapped = new WeakSet<object>();

/** The names the wrapper skips on every prototype. */
const UNWRAPPED = new Set<PropertyKey>(['constructor']);

/** The shell's own `alarm()` checks the guard itself and is never wrapped; a class's own `alarm()` is refused. */
const SHELL_ALARM = 'alarm';

/** The method that passes the guard on an object not set up. */
const CREATE = 'createObject';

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
      scheduler: newScheduler(),
      newScheduler,
      setUp: false,
    });
    void ctx
      .blockConcurrencyWhile(async () => {
        // A class field is set once `super()` returns, after this constructor: one named `alarm` is seen a turn later.
        await Promise.resolve();
        if (Object.hasOwn(this, SHELL_ALARM)) {
          throw new AlarmOnObjectClassError(this.constructor.name);
        }
        const state = stateOf(this);
        state.setUp = ctx.storage.kv.get(SET_UP_KEY) === true;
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
   * up after it. Until it returns, other calls return `NotSetUp`. If the setup throws, the object is cleared and stays
   * not set up, and the error is rethrown.
   */
  async createObject(): Promise<void> {
    const state = stateOf(this);
    await state.erasing?.catch(() => undefined);
    if (state.setUp) return;
    state.creating ??= setUpObject(state, this.ctx).finally(() => {
      state.creating = undefined;
    });
    return state.creating;
  }

  /**
   * Deletes what the object made outside itself, its alarm and all its storage; it is then not set up. From its start
   * other calls return `NotSetUp`, and a `createObject()` waits for it. If a delete throws, the object stays set up.
   */
  async eraseObject(): Promise<void> {
    const state = stateOf(this);
    state.erasing = eraseSetUp(state, this.ctx).finally(() => {
      state.erasing = undefined;
    });
    return state.erasing;
  }

  /**
   * The object's schema version and its scheduler's status, in the shape do-scheduler's `logSweepSummary` takes. It
   * writes nothing; as the first call after a start it performs the start's pending re-arm, as every call does.
   */
  async objectStatus(): Promise<ObjectStatus> {
    const state = stateOf(this);
    const when = lastApplied(this.ctx);
    const entry = state.migrations.journal.entries.find((e) => e.when === when);
    const schema = when === undefined ? null : { when, tag: entry?.tag ?? null };
    return { schema, ...(await state.scheduler.status()) };
  }

  /**
   * Clears a breaker trip whose cause was data, not code, and re-arms the alarm as the guard allows; a loop still
   * broken trips again. A deploy of another version clears a trip whose cause was code.
   */
  async resetSchedulerBreaker(): Promise<void> {
    await stateOf(this).scheduler.resetBreaker();
  }

  /**
   * Delegates to the scheduler, the object's one alarm owner. An alarm first awaits the erase in flight, then the
   * create in flight: on an object then not set up it does nothing and leaves no alarm; after an erase that failed,
   * the object is still set up and the scheduler runs the wake.
   */
  async alarm(): Promise<void> {
    const state = stateOf(this);
    await state.erasing?.catch(() => undefined);
    await state.creating?.catch(() => undefined);
    if (!state.setUp) return;
    await state.scheduler.alarm();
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
 * `ref`. On an object neither set up nor creating it writes nothing and returns `NotSetUp`; a setup may call it. While
 * the breaker is tripped it writes the row and arms nothing. A module function, not a member of the object, so no RPC
 * caller reaches it.
 */
export async function scheduleTask<Name extends string>(
  object: ObjectShell<Name, never>,
  name: NoInfer<Name>,
  when: ScheduleWhen,
): Promise<NotSetUp | undefined> {
  const state = stateOf(object);
  if (!state.setUp && !isCreating(object)) return notSetUp('scheduleTask');
  await state.scheduler.scheduleTask(name, when);
  return undefined;
}

/**
 * Removes the class's task `name` for `target.ref` from `object`, if there is one, as do-scheduler's `cancelTask()`.
 */
export async function cancelTask<Name extends string>(
  object: ObjectShell<Name, never>,
  name: NoInfer<Name>,
  target?: TaskTarget,
): Promise<void> {
  await stateOf(object).scheduler.cancelTask(name, target);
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

/** `eraseObject()`'s work: refuses other calls from its start, and on a failure leaves the object set up. */
async function eraseSetUp(state: ShellState, ctx: DurableObjectState): Promise<void> {
  state.setUp = false;
  try {
    await erase(state, ctx, { carryOn: false });
  } catch (error) {
    state.setUp = ctx.storage.kv.get(SET_UP_KEY) === true;
    throw error;
  }
}

/**
 * The shell's one erase, and its only `deleteAll()`: the product's external delete, then the alarm and all storage,
 * then a fresh scheduler, which keeps none of the old one's table state or alarm time; the object is then not set up.
 * A failing external delete stops it, or with `carryOn` is returned once the rest ran.
 */
async function erase(
  state: ShellState,
  ctx: DurableObjectState,
  { carryOn }: { carryOn: boolean },
): Promise<unknown> {
  let deleteError: unknown;
  try {
    await state.options.deleteExternal?.(state.object);
  } catch (error) {
    if (!carryOn) throw error;
    deleteError = error;
  }
  await ctx.storage.deleteAlarm();
  await ctx.storage.deleteAll();
  state.scheduler = state.newScheduler();
  state.setUp = false;
  return deleteError;
}

function notSetUp(method: string): NotSetUp {
  return { notSetUp: true, method };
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
 * The wrapper: on an object not set up, the typed result (a 404 for `fetch`); otherwise, while the scheduler's start
 * left the alarm's re-arm pending, the re-arm and then the method; with nothing pending, the method, called directly.
 * The re-arm clears its mark before its first await, so a method the call reaches inside itself is called directly.
 */
function guard(name: string, method: Method): Method {
  const wrapper = function (this: object, ...args: unknown[]): unknown {
    const state = stateOf(this);
    if (name !== CREATE && !state.setUp) {
      return name === 'fetch' ? Response.json(notSetUp(name), { status: 404 }) : notSetUp(name);
    }
    if (state.scheduler.rearmPending) {
      return state.scheduler.rearmIfPending().then(() => method.apply(this, args));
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

/**
 * Brings a set-up object's schema to the class's newest migration: with no migrations table nothing runs; a table
 * with no row is older than any migration. A failure is logged, naming the object and the migrations being applied,
 * then rethrown; drizzle's migrator rolls them all back.
 */
async function upgradeSchema(instance: object, ctx: DurableObjectState): Promise<void> {
  const state = stateOf(instance);
  if (!hasMigrationsTable(ctx)) return;
  const last = lastApplied(ctx) ?? Number.NEGATIVE_INFINITY;
  const pending = state.migrations.journal.entries.filter((e) => e.when > last).map((e) => e.tag);
  try {
    await migrate(drizzle(ctx.storage), state.migrations);
  } catch (error) {
    log.error('object_schema_upgrade_failed', {
      className: state.name,
      objectId: ctx.id.toString(),
      objectName: ctx.id.name,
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
