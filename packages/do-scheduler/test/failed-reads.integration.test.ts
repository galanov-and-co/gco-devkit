/**
 * Scope "failed reads": the daily step's list and the deletion of old failed rows read the same number of rows
 * however many armed rows the table holds, and a bounded number however many rows failed. `status()` also looks for
 * tasks being retried, among a bounded number of armed rows.
 */
import { evictDurableObject } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { DAY_MS, FAILED_RETENTION_MS } from '../src/failed.js';
import { FAILED_DELETE_LIMIT, deleteFailedBefore, failedTasks } from '../src/queries.js';
import { FAILED_CHECKED_KEY, TABLE } from '../src/table.js';
import { MINUTE, T0, freshObject, inObject, startClock, stopClock } from './helpers.ts';
import type { Stub } from './helpers.ts';

beforeEach(startClock);
afterEach(stopClock);

const FEW = 1;
const MANY = 300;
/** Above what the failed rows read, and far below `MANY`. */
const BOUND = 20;

async function readsWith(armed: number): Promise<Record<string, number>> {
  const stub = freshObject();
  await stub.schedule('ok', { ref: 'seed', at: T0 + 100 * MINUTE });
  return inObject(stub, async (_instance, state) => {
    const { sql } = state.storage;
    sql.exec(
      `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?)
       INSERT INTO ${TABLE} (task, ref, due_at, attempts, created_at, updated_at)
       SELECT 'ok', 'armed-' || i, ? + i, 0, ?, ? FROM n`,
      armed,
      T0 + 200 * MINUTE,
      T0,
      T0,
    );
    sql.exec(
      `INSERT INTO ${TABLE} (task, ref, due_at, attempts, failed_at, created_at, updated_at)
       VALUES ('fail', 'old', NULL, 3, ?, ?, ?), ('fail', 'recent', NULL, 3, ?, ?, ?)`,
      T0 - 2000,
      T0,
      T0,
      T0 - 1000,
      T0,
      T0,
    );
    const exec = vi.spyOn(sql, 'exec');
    const readBy = async (call: () => unknown): Promise<number> => {
      exec.mockClear();
      await call();
      return exec.mock.results.reduce(
        (sum, result) => sum + (result.type === 'return' ? result.value.rowsRead : 0),
        0,
      );
    };
    const reads = {
      list: await readBy(() => failedTasks(sql, 100)),
      deletion: await readBy(() => deleteFailedBefore(sql, T0 - 1500)),
    };
    exec.mockRestore();
    expect(failedTasks(sql, 100).oldest.map((task) => task.ref)).toEqual(['recent']);
    return reads;
  });
}

/** An object holding `count` failed rows, oldest first as `f-1`, `f-2` and on. */
async function withFailed(
  count: number,
  at = T0 - 1000,
  dueAt: number | null = null,
): Promise<Stub> {
  const stub = freshObject();
  await stub.schedule('ok', { ref: 'seed', at: T0 + 100 * MINUTE });
  await inObject(stub, (_instance, state) => {
    state.storage.sql.exec(
      `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?)
       INSERT INTO ${TABLE} (task, ref, due_at, attempts, failed_at, created_at, updated_at)
       SELECT 'fail', 'f-' || i, ?, 3, ? + i, ?, ? FROM n`,
      count,
      dueAt,
      at,
      T0,
      T0,
    );
  });
  return stub;
}

/** An object holding `count` tasks waiting for their first try. */
async function withArmed(count: number): Promise<Stub> {
  const stub = freshObject();
  await stub.schedule('ok', { ref: 'seed', at: T0 + 100 * MINUTE });
  await inObject(stub, (_instance, state) => {
    state.storage.sql.exec(
      `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?)
       INSERT INTO ${TABLE} (task, ref, due_at, attempts, created_at, updated_at)
       SELECT 'ok', 'a-' || i, ? + i, 0, ?, ? FROM n`,
      count,
      T0 + 200 * MINUTE,
      T0,
      T0,
    );
  });
  return stub;
}

/** What `status()` and the daily step read with `count` failed rows, none past retention. */
async function failedReads(count: number): Promise<Record<string, number>> {
  const stub = await withFailed(count);
  await inObject(stub, (_instance, state) =>
    state.storage.kv.put(FAILED_CHECKED_KEY, T0 - 2 * DAY_MS),
  );
  await evictDurableObject(stub);
  return inObject(stub, async (instance, state) => {
    const exec = vi.spyOn(state.storage.sql, 'exec');
    const readBy = async (call: () => unknown): Promise<number> => {
      exec.mockClear();
      await call();
      return exec.mock.results.reduce(
        (sum, result) => sum + (result.type === 'return' ? result.value.rowsRead : 0),
        0,
      );
    };
    const reads = {
      status: await readBy(() => instance.scheduler.status()),
      daily: await readBy(() => instance.scheduler.cancelTask('ok', { ref: 'missing' })),
    };
    exec.mockRestore();
    return reads;
  });
}

describe('failed reads', () => {
  it('reads a bounded number of rows, independent of the armed row count', async () => {
    const few = await readsWith(FEW);
    const many = await readsWith(MANY);
    expect(many).toEqual(few);
    for (const read of Object.values(many)) expect(read).toBeLessThan(BOUND);
  });

  it('status() reads the same rows at 1,100 and at 1,500 armed rows', async () => {
    const readAt = async (armed: number): Promise<number> =>
      inObject(await withArmed(armed), async (instance, state) => {
        const exec = vi.spyOn(state.storage.sql, 'exec');
        await instance.scheduler.status();
        const read = exec.mock.results.reduce(
          (sum, result) => sum + (result.type === 'return' ? result.value.rowsRead : 0),
          0,
        );
        exec.mockRestore();
        return read;
      });
    expect(await readAt(1500)).toBe(await readAt(1100));
  });

  it('counts up to the limit and lists the oldest 100', async () => {
    const stub = await withFailed(1001);
    const status = await stub.status();
    expect(status.failedTaskCount).toBe(1000);
    expect(status.failedTasks).toHaveLength(100);
    expect(status.failedTasks[0]?.ref).toBe('f-1');
  });

  it('status() and the daily step read the same rows at 1,100 and at 1,500 failed rows', async () => {
    const [few, many] = [await failedReads(1100), await failedReads(1500)];
    expect(many).toEqual(few);
    // The count stops at its limit and the list at 100; a little over for the status checks.
    for (const read of Object.values(many)) expect(read).toBeLessThan(1200);
    for (const read of Object.values(many)) expect(read).toBeGreaterThan(0);
  });

  it('a failed row with a next run is counted, listed and never deleted', async () => {
    const stub = freshObject();
    await stub.schedule('ok', { ref: 'seed', at: T0 + 100 * MINUTE });
    const old = T0 - 40 * DAY_MS;
    await inObject(stub, (_instance, state) => {
      state.storage.sql.exec(
        `INSERT INTO ${TABLE} (task, ref, due_at, attempts, failed_at, created_at, updated_at)
         VALUES ('fail', 'repeating', ?, 3, ?, ?, ?), ('fail', 'ended', NULL, 3, ?, ?, ?)`,
        T0 + 100 * MINUTE,
        old,
        T0,
        T0,
        old - 1,
        T0,
        T0,
      );
      state.storage.kv.put(FAILED_CHECKED_KEY, T0 - 2 * DAY_MS);
    });
    await evictDurableObject(stub);
    await stub.cancel('ok', { ref: 'missing' });
    const status = await stub.status();
    expect(status.failedTaskCount).toBe(1);
    expect(status.failedTasks.map((task) => task.ref)).toEqual(['repeating']);
  });

  it('deletes one batch a step, oldest first, and stores its time only once drained', async () => {
    const stub = await withFailed(2005, T0 - FAILED_RETENTION_MS - DAY_MS);
    const before = T0 - 2 * DAY_MS;
    await inObject(stub, (_instance, state) => state.storage.kv.put(FAILED_CHECKED_KEY, before));
    await evictDurableObject(stub);
    const step = async (): Promise<{ left: number; checked: unknown; oldest: string }> => {
      await stub.cancel('ok', { ref: 'missing' });
      return inObject(stub, (_instance, state) => ({
        left: state.storage.sql
          .exec<{ n: number }>(`SELECT COUNT(*) AS n FROM ${TABLE} WHERE failed_at IS NOT NULL`)
          .one().n,
        checked: state.storage.kv.get(FAILED_CHECKED_KEY),
        oldest:
          state.storage.sql
            .exec<{ ref: string }>(
              `SELECT ref FROM ${TABLE} WHERE failed_at IS NOT NULL ORDER BY failed_at LIMIT 1`,
            )
            .toArray()[0]?.ref ?? '',
      }));
    };
    expect(await step()).toEqual({
      left: 1005,
      checked: before,
      oldest: 'f-1001',
    });
    // A new instance resumes: nothing about the backlog is held in memory.
    await evictDurableObject(stub);
    expect((await step()).left).toBe(5);
    expect(await step()).toEqual({ left: 0, checked: T0, oldest: '' });
  });

  it('a backlog of exactly one batch takes a second step to store its time', async () => {
    const stub = await withFailed(FAILED_DELETE_LIMIT, T0 - FAILED_RETENTION_MS - DAY_MS);
    const before = T0 - 2 * DAY_MS;
    await inObject(stub, (_instance, state) => state.storage.kv.put(FAILED_CHECKED_KEY, before));
    await evictDurableObject(stub);
    await stub.cancel('ok', { ref: 'missing' });
    const checked = (): Promise<unknown> =>
      inObject(stub, (_instance, state) => state.storage.kv.get(FAILED_CHECKED_KEY));
    expect(await checked()).toBe(before);
    await stub.cancel('ok', { ref: 'missing' });
    expect(await checked()).toBe(T0);
  });

  it('the deletion reads no failed row that holds a next run', async () => {
    const stub = await withFailed(1500, T0 - FAILED_RETENTION_MS - DAY_MS, T0 + DAY_MS);
    const read = await inObject(stub, (_instance, state) => {
      const { sql } = state.storage;
      sql.exec(
        `INSERT INTO ${TABLE} (task, ref, due_at, attempts, failed_at, created_at, updated_at)
         VALUES ('fail', 'ended', NULL, 3, ?, ?, ?)`,
        T0 - FAILED_RETENTION_MS - 1,
        T0,
        T0,
      );
      const exec = vi.spyOn(sql, 'exec');
      expect(deleteFailedBefore(sql, T0 - FAILED_RETENTION_MS)).toBe(1);
      const rowsRead = exec.mock.results.reduce(
        (sum, result) => sum + (result.type === 'return' ? result.value.rowsRead : 0),
        0,
      );
      exec.mockRestore();
      return rowsRead;
    });
    expect(read).toBeGreaterThan(0);
    expect(read).toBeLessThan(BOUND);
  });
});
