import { log } from '@galanov-and-co/workers-logging';
import { DurableObject } from 'cloudflare:workers';
import { drizzle, type DrizzleSqliteDODatabase } from 'drizzle-orm/durable-sqlite';
import { migrate } from 'drizzle-orm/durable-sqlite/migrator';

import type { Env } from '#/env.js';

/**
 * The lifecycle every Durable Object class of this host shares: each class module extends `ObjectShell`, passing its
 * name and its migrations. An object is not set up until `createObject()` has created its schema and run the
 * product's setup; any other call on it writes nothing and returns `NotSetUp`. While the create runs the object is
 * creating (`isCreating()`): the setup may call the shell's helpers and storage, but not the class's methods. Its
 * start, in the constructor, brings a set-up object's schema to the newest migration. `eraseObject()` deletes
 * everything it holds, and `objectStatus()` reports its schema version.
 */

/** A class's migrations, as drizzle-kit's `migrations.js` in `drizzle/<Class>/` exports them. */
export type ClassMigrations = Parameters<typeof migrate>[1];

/** What a class passes the shell. */
export interface ObjectShellOptions {
  /** The class's name, as `src/worker.generated.ts` lists it. */
  readonly name: string;
  readonly migrations: ClassMigrations;
  /**
   * The product's setup, run once by `createObject()` after the schema exists; it may write and call out. It may call
   * the shell's helpers and storage, but not the class's methods: until it returns they return `NotSetUp`.
   */
  readonly setup?: () => Promise<void> | void;
  /**
   * Deletes what the object made outside itself. The shell's erase runs it first, for `eraseObject()` and when the
   * setup throws, so it must accept data that was never created.
   */
  readonly deleteExternal?: () => Promise<void> | void;
  /**
   * The product's alarm handler; the shell runs it only on an object set up. A class that declares its own `alarm()`
   * in place of this gets it guarded as any method.
   */
  readonly alarm?: () => Promise<void> | void;
}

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

/** `objectStatus()`'s answer. */
export interface ObjectStatus {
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

/** Cloudflare's spend limit stopped Durable Objects for this account ("Exceeded the account's spending cap…"). */
export class SpendLimitError extends Error {
  constructor(cause: Error) {
    super(`Durable Objects stopped by the account's spend limit: ${cause.message}`, { cause });
    this.name = 'SpendLimitError';
  }
}

/**
 * Test hooks: the start calls `onStart` as its last statement, and `upgradeSchema()` calls `onMigration` for each
 * migration it applied. Shipped empty; no production code assigns them.
 */
export const shellHooks: {
  onStart?(className: string): void;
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
  readonly options: ObjectShellOptions;
  setUp: boolean;
  /** The `createObject()` in flight, which a concurrent one awaits. */
  creating?: Promise<void>;
  /** The `eraseObject()` in flight, which a concurrent create awaits. */
  erasing?: Promise<void>;
}

const states = new WeakMap<object, ShellState>();

/** The prototypes already wrapped. */
const wrapped = new WeakSet<object>();

/** The names the wrapper skips on every prototype. */
const UNWRAPPED = new Set<PropertyKey>(['constructor']);

/** The shell's own `alarm()` checks the guard itself; a class's own `alarm()` is wrapped as any method. */
const SHELL_ALARM = 'alarm';

/** The method that passes the guard on an object not set up. */
const CREATE = 'createObject';

export class ObjectShell extends DurableObject<Env> {
  /** The class's Drizzle database. */
  protected readonly db: DrizzleSqliteDODatabase;

  constructor(ctx: DurableObjectState, env: Env, options: ObjectShellOptions) {
    super(ctx, env);
    guardPrototypes(this);
    this.db = drizzle(ctx.storage);
    states.set(this, { name: options.name, migrations: options.migrations, options, setUp: false });
    void ctx
      .blockConcurrencyWhile(async () => {
        const state = stateOf(this);
        state.setUp = ctx.storage.kv.get(SET_UP_KEY) === true;
        if (state.setUp) await upgradeSchema(this, ctx);
        shellHooks.onStart?.(state.name);
      })
      .catch(() => {
        // A failed start resets the object, so the next request starts it again; `upgradeSchema()` logged the cause.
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

  /** The object's schema version. */
  objectStatus(): ObjectStatus {
    const state = stateOf(this);
    const when = lastApplied(this.ctx);
    if (when === undefined) return { schema: null };
    const entry = state.migrations.journal.entries.find((e) => e.when === when);
    return { schema: { when, tag: entry?.tag ?? null } };
  }

  /** Runs the product's alarm; an alarm on an object not set up, or erased while it was held, does nothing. */
  async alarm(): Promise<void> {
    const state = stateOf(this);
    if (!state.setUp) return;
    await state.options.alarm?.();
  }
}

function stateOf(instance: object): ShellState {
  return states.get(instance)!;
}

/**
 * Whether `object`'s `createObject()` is running: its setup has not returned. A module function, not a member of the
 * object, so RPC cannot reach it; the shell's own helpers read it to accept a call the setup makes.
 */
export function isCreating(object: ObjectShell): boolean {
  const state = stateOf(object);
  return state.creating !== undefined && !state.setUp;
}

/** Creates the schema, runs the setup and writes the mark; on a failure erases the object and throws the error. */
async function setUpObject(state: ShellState, ctx: DurableObjectState): Promise<void> {
  try {
    await createSchema(state, ctx);
    await state.options.setup?.();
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
 * The shell's one erase, and its only `deleteAll()`: the product's external delete, then the alarm and all storage;
 * the object is then not set up. A failing external delete stops it, or with `carryOn` is returned once the rest ran.
 */
async function erase(
  state: ShellState,
  ctx: DurableObjectState,
  { carryOn }: { carryOn: boolean },
): Promise<unknown> {
  let deleteError: unknown;
  try {
    await state.options.deleteExternal?.();
  } catch (error) {
    if (!carryOn) throw error;
    deleteError = error;
  }
  await ctx.storage.deleteAlarm();
  await ctx.storage.deleteAll();
  state.setUp = false;
  return deleteError;
}

function notSetUp(method: string): NotSetUp {
  return { notSetUp: true, method };
}

/**
 * Walks the instance's prototype chain from its class down to, not including, `DurableObject.prototype`: first refuses
 * any accessor on any prototype, then wraps each prototype once.
 */
function guardPrototypes(instance: ObjectShell): void {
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
    }
  }
  for (const proto of chain) {
    if (wrapped.has(proto)) continue;
    wrapped.add(proto);
    for (const key of Reflect.ownKeys(proto)) {
      if (UNWRAPPED.has(key) || (key === SHELL_ALARM && proto === ObjectShell.prototype)) continue;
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
 * The wrapper: on an object not set up, the typed result (a 404 for `fetch`, nothing for `alarm`); otherwise the
 * method, called directly.
 */
function guard(name: string, method: Method): Method {
  const wrapper = function (this: object, ...args: unknown[]): unknown {
    if (name !== CREATE && !stateOf(this).setUp) {
      if (name === 'fetch') return Response.json(notSetUp(name), { status: 404 });
      return name === SHELL_ALARM ? Promise.resolve() : notSetUp(name);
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
async function upgradeSchema(instance: ObjectShell, ctx: DurableObjectState): Promise<void> {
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
