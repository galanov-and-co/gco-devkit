/** Shared set-up for the fixture tests: a fresh object per test, a fake clock, and spies on storage. */
import { env, runInDurableObject } from 'cloudflare:test';
import { vi } from 'vitest';
import type { MockInstance } from 'vitest';

import type { ScheduledObject } from './fixture/worker.ts';
import { journal } from './fixture/worker.ts';

/** A time far ahead of the real clock, so no alarm a test sets fires on its own; tests fire them. */
export const T0 = Date.UTC(2030, 0, 1);
export const MINUTE = 60_000;

export type Stub = DurableObjectStub<ScheduledObject>;

/** A new object, unique to the calling test. */
export function freshObject(): Stub {
  return env.SCHEDULED.getByName(crypto.randomUUID());
}

/** A new stub to the same object: a stub that saw the object reset is broken for good. */
export function sameObject(stub: Stub): Stub {
  return env.SCHEDULED.get(stub.id);
}

/** Starts the fake clock at `T0` and empties the journal. */
export function startClock(): void {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(T0);
  journal.length = 0;
}

export function stopClock(): void {
  vi.useRealTimers();
}

export function inObject<R>(
  stub: Stub,
  callback: (instance: ScheduledObject, state: DurableObjectState) => R | Promise<R>,
): Promise<R> {
  return runInDurableObject<ScheduledObject, R>(stub, callback);
}

/** The names of the user tables in the object's database. */
export function userTables(state: DurableObjectState): string[] {
  return state.storage.sql
    .exec<{ name: string }>(
      `SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE '\\_cf\\_%' ESCAPE '\\' AND name <> '__cf_kv' ORDER BY name`,
    )
    .toArray()
    .map((row) => row.name);
}

// A type, not an interface: `exec`'s row type must satisfy `Record<string, SqlStorageValue>`.
// eslint-disable-next-line @typescript-eslint/consistent-type-definitions -- see above
export type TaskRow = {
  task: string;
  ref: string;
  due_at: number | null;
  cron: string | null;
  attempts: number;
  failed_at: number | null;
  created_at: number;
  updated_at: number;
};

export function rows(state: DurableObjectState): TaskRow[] {
  return state.storage.sql
    .exec<TaskRow>('SELECT * FROM __scheduled_task ORDER BY task, ref')
    .toArray();
}

/** Spies on every statement the object runs; `written()` and `read()` sum the rows they wrote and read. */
export function spyOnSql(state: DurableObjectState): {
  exec: MockInstance<SqlStorage['exec']>;
  written(): number;
  read(): number;
  statements(): string[];
} {
  const exec = vi.spyOn(state.storage.sql, 'exec');
  const total = (count: 'rowsWritten' | 'rowsRead') =>
    exec.mock.results.reduce(
      (sum, result) =>
        sum + (result.type === 'return' ? (result.value as SqlStorageCursor<never>)[count] : 0),
      0,
    );
  return {
    exec,
    written: () => total('rowsWritten'),
    read: () => total('rowsRead'),
    statements: () => exec.mock.calls.map((call) => call[0]),
  };
}
