/**
 * Scope "table": only `schedule()` creates the scheduler's table, and later calls in the wake run no check; a
 * read or a `cancel()` without the table writes nothing. Besides its key's, the table holds three partial indexes:
 * `__scheduled_task_by_due_at`, which both reads of armed rows use, `__scheduled_task_by_failed_at`, which the
 * failed-task count and list use, and `__scheduled_task_ended_by_failed_at`, which the deletion of old failed rows
 * uses.
 */
import { evictDurableObject, runDurableObjectAlarm } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  DELETE_FAILED_SQL,
  DUE_SQL,
  EARLIEST_SQL,
  FAILED_COUNT_SQL,
  FAILED_LIST_SQL,
} from '../src/queries.js';
import { DUE_AT_INDEX, ENDED_INDEX, FAILED_AT_INDEX, TABLE } from '../src/table.js';
import {
  MINUTE,
  T0,
  freshObject,
  inObject,
  rows,
  spyOnSql,
  startClock,
  stopClock,
  userTables,
} from './helpers.ts';

beforeEach(startClock);
afterEach(stopClock);

describe('table', () => {
  it('creates the table at the first schedule() in a wake, and runs no check after it', async () => {
    const stub = freshObject();
    const { first, second } = await inObject(stub, async (instance, state) => {
      expect(userTables(state)).toEqual([]);
      const sql = spyOnSql(state);
      await instance.scheduler.schedule('ok', { ref: 'a', at: T0 + MINUTE });
      const first = sql.statements();
      sql.exec.mockClear();
      await instance.scheduler.schedule('ok', { ref: 'b', at: T0 + 2 * MINUTE });
      const second = sql.statements();
      sql.exec.mockRestore();
      expect(userTables(state)).toEqual([TABLE]);
      return { first, second };
    });
    expect(first.some((statement) => statement.includes('sqlite_master'))).toBe(true);
    expect(first.some((statement) => statement.startsWith('CREATE TABLE'))).toBe(true);
    // The second call is the upsert alone: no existence check, no create, no alarm read from the table.
    expect(second).toHaveLength(1);
    expect(second[0]).toMatch(/^INSERT INTO __scheduled_task/);
  });

  it('a new wake finds the table once, then runs no check', async () => {
    const stub = freshObject();
    await stub.schedule('ok', { ref: 'a', at: T0 + MINUTE });
    await evictDurableObject(stub);
    const { unstarted, started, second } = await inObject(stub, async (instance, state) => {
      const sql = spyOnSql(state);
      await instance.newScheduler().schedule('ok', { ref: 'b', at: T0 + 2 * MINUTE });
      const unstarted = sql.statements();
      sql.exec.mockClear();
      const scheduler = instance.newScheduler();
      await scheduler.start();
      await scheduler.schedule('ok', { ref: 'c', at: T0 + 3 * MINUTE });
      const started = sql.statements();
      sql.exec.mockClear();
      await scheduler.schedule('ok', { ref: 'd', at: T0 + 4 * MINUTE });
      const second = sql.statements();
      sql.exec.mockRestore();
      return { unstarted, started, second };
    });
    for (const first of [unstarted, started]) {
      expect(first.filter((statement) => statement.includes('sqlite_master'))).toHaveLength(1);
      expect(first.some((statement) => statement.startsWith('CREATE'))).toBe(false);
    }
    expect(second).toHaveLength(1);
  });

  it('a cancel() on an object without the table writes nothing and creates nothing', async () => {
    const stub = freshObject();
    const written = await inObject(stub, async (instance, state) => {
      const sql = spyOnSql(state);
      await instance.scheduler.cancel('ok', { ref: 'a' });
      await instance.scheduler.cancel('ok');
      const written = sql.written();
      sql.exec.mockRestore();
      expect(userTables(state)).toEqual([]);
      expect([...state.storage.kv.list()]).toEqual([]);
      expect(await state.storage.getAlarm()).toBeNull();
      return written;
    });
    expect(written).toBe(0);
  });

  it('a run on an object without the table writes nothing and creates nothing', async () => {
    const stub = freshObject();
    await inObject(stub, async (_instance, state) => {
      await state.storage.setAlarm(T0);
    });
    const written = await inObject(stub, (_instance, state) => {
      const sql = spyOnSql(state);
      return { sql };
    }).then(async ({ sql }) => {
      expect(await runDurableObjectAlarm(stub)).toBe(true);
      const written = sql.written();
      sql.exec.mockRestore();
      return written;
    });
    expect(written).toBe(0);
    await inObject(stub, async (_instance, state) => {
      expect(userTables(state)).toEqual([]);
      expect([...state.storage.kv.list()]).toEqual([]);
      expect(await state.storage.getAlarm()).toBeNull();
    });
  });

  it('holds three partial indexes besides its key, and each read uses its own', async () => {
    const stub = freshObject();
    await stub.schedule('ok', { ref: 'a', at: T0 + MINUTE });
    await inObject(stub, (_instance, state) => {
      const indexes = state.storage.sql
        .exec<{ name: string; origin: string; partial: number; unique: number }>(
          `SELECT name, origin, partial, "unique" FROM pragma_index_list('${TABLE}') ORDER BY name`,
        )
        .toArray();
      const own = indexes.filter((index) => index.origin !== 'pk');
      expect(own).toEqual([
        { name: DUE_AT_INDEX, origin: 'c', partial: 1, unique: 0 },
        { name: FAILED_AT_INDEX, origin: 'c', partial: 1, unique: 0 },
        { name: ENDED_INDEX, origin: 'c', partial: 1, unique: 0 },
      ]);
      expect(indexes.filter((index) => index.origin === 'pk')).toHaveLength(1);
      const columns = state.storage.sql
        .exec<{ name: string }>(
          `SELECT name FROM pragma_index_info('${DUE_AT_INDEX}') ORDER BY seqno`,
        )
        .toArray()
        .map((column) => column.name);
      expect(columns).toEqual(['due_at']);
      const definition = state.storage.sql
        .exec<{ sql: string }>(
          `SELECT sql FROM sqlite_master WHERE type = 'index' AND name = ?`,
          DUE_AT_INDEX,
        )
        .one().sql;
      expect(definition).toMatch(/WHERE due_at IS NOT NULL$/);
      const failedDefinition = state.storage.sql
        .exec<{ sql: string }>(
          `SELECT sql FROM sqlite_master WHERE type = 'index' AND name = ?`,
          FAILED_AT_INDEX,
        )
        .one().sql;
      expect(failedDefinition).toMatch(/\(failed_at\) WHERE failed_at IS NOT NULL$/);
      const endedDefinition = state.storage.sql
        .exec<{ sql: string }>(
          `SELECT sql FROM sqlite_master WHERE type = 'index' AND name = ?`,
          ENDED_INDEX,
        )
        .one().sql;
      expect(endedDefinition).toMatch(
        /\(failed_at\) WHERE failed_at IS NOT NULL AND due_at IS NULL$/,
      );
      for (const [query, bindings, index] of [
        [FAILED_COUNT_SQL, [1000], FAILED_AT_INDEX],
        [FAILED_LIST_SQL, [100], FAILED_AT_INDEX],
        [DELETE_FAILED_SQL, [1, 1000], ENDED_INDEX],
      ] as const) {
        const steps = state.storage.sql
          .exec<{ detail: string }>(`EXPLAIN QUERY PLAN ${query}`, ...bindings)
          .toArray()
          .map((step) => step.detail);
        expect(steps.some((detail) => detail.includes(`INDEX ${index}`))).toBe(true);
        expect(steps.filter((detail) => detail.includes('TEMP B-TREE FOR ORDER'))).toEqual([]);
      }

      for (const [query, bindings] of [
        [DUE_SQL, [T0, 50]],
        [EARLIEST_SQL, []],
      ] as const) {
        const plan = state.storage.sql
          .exec<{ detail: string }>(`EXPLAIN QUERY PLAN ${query}`, ...bindings)
          .toArray()
          .map((step) => step.detail);
        expect(plan.some((detail) => detail.includes(`INDEX ${DUE_AT_INDEX}`))).toBe(true);
        expect(
          plan.filter(
            (detail) => /^SCAN __scheduled_task\b/.test(detail) && !/USING .*INDEX/.test(detail),
          ),
        ).toEqual([]);
      }
    });
  });

  it('stores an object-wide task under the empty ref and hands its handler no ref', async () => {
    const stub = freshObject();
    await stub.schedule('ok', { at: T0 });
    await inObject(stub, (_instance, state) => {
      expect(rows(state).map((row) => [row.task, row.ref])).toEqual([['ok', '']]);
    });
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    const { journal } = await import('./fixture/worker.ts');
    expect(journal.map((entry) => [entry.task, entry.ref])).toEqual([['ok', undefined]]);
  });
});
