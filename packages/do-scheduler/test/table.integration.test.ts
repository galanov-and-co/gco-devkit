/**
 * Scope "table": only `scheduleTask()` creates the scheduler's table, and every call finds the table as storage holds it; a
 * read or a `cancelTask()` without the table writes nothing. Besides its key's, the table holds three partial indexes:
 * `__scheduled_task_by_due_at`, which both reads of armed rows use, `__scheduled_task_by_failed_at`, which the
 * failed-task count and list use, and `__scheduled_task_ended_by_failed_at`, which the deletion of old failed rows
 * uses.
 */
import { evictDurableObject, runDurableObjectAlarm } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  DELETE_FAILED_SQL,
  DUE_SQL,
  EARLIEST_SQL,
  FAILED_COUNT_SQL,
  FAILED_LIST_SQL,
} from '../src/queries.js';
import { DUE_AT_INDEX, ENDED_INDEX, FAILED_AT_INDEX, TABLE } from '../src/table.js';
import { journal } from './fixture/worker.ts';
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
  it('creates the table at the first scheduleTask(), and later calls ask for it at no row read', async () => {
    const stub = freshObject();
    await inObject(stub, async (instance, state) => {
      expect(userTables(state)).toEqual([]);
      const sql = spyOnSql(state);
      await instance.scheduler.scheduleTask('ok', { ref: 'a', at: T0 + MINUTE });
      expect(sql.statements().some((statement) => statement.startsWith('CREATE TABLE'))).toBe(true);
      sql.exec.mockClear();
      await instance.scheduler.scheduleTask('ok', { ref: 'b', at: T0 + 2 * MINUTE });
      expect(sql.statements().some((statement) => statement.startsWith('CREATE'))).toBe(false);
      const checks = sql.exec.mock.results.filter((_result, index) =>
        sql.statements()[index]?.includes('pragma_table_info'),
      );
      expect(checks.length).toBeGreaterThan(0);
      for (const check of checks) {
        expect((check.value as SqlStorageCursor<never>).rowsRead).toBe(0);
      }
      sql.exec.mockRestore();
      expect(userTables(state)).toEqual([TABLE]);
    });
  });

  it.each([
    ["the object's first", false],
    ['a later', true],
  ])(
    '%s scheduleTask() rolled back with its transaction leaves nothing, and the next one is stored and armed',
    async (_, scheduledBefore) => {
      await inObject(freshObject(), async (instance, state) => {
        const { scheduler } = instance;
        if (scheduledBefore) {
          await scheduler.scheduleTask('ok', { ref: 'far', at: T0 + 60 * MINUTE });
        }
        const before = await state.storage.getAlarm();
        await expect(
          state.storage.transaction(async () => {
            await scheduler.scheduleTask('ok', { ref: 'lost', at: T0 + MINUTE });
            throw new Error('rolled back');
          }),
        ).rejects.toThrow('rolled back');
        expect(await state.storage.getAlarm()).toBe(before);
        await expect(scheduler.readTask('ok', { ref: 'lost' })).resolves.toBeNull();

        // Later than the lost task's time: an alarm time remembered from it would leave this one unarmed.
        await scheduler.scheduleTask('ok', { ref: 'kept', at: T0 + 5 * MINUTE });
        expect(await state.storage.getAlarm()).toBe(T0 + 5 * MINUTE);
        await expect(scheduler.readTask('ok', { ref: 'kept' })).resolves.toMatchObject({
          dueAt: T0 + 5 * MINUTE,
        });
      });
    },
  );

  it('runs on time what an object stored under 1.x, whose table this version finds as it stands', async () => {
    const stub = freshObject();
    await inObject(stub, async (_instance, state) => {
      // The table, its keys and its alarm as 1.x wrote them, copied here so a change to the package's own cannot
      // follow into this test.
      for (const statement of [
        `CREATE TABLE __scheduled_task (
          task TEXT NOT NULL, ref TEXT NOT NULL, due_at INTEGER, cron TEXT, attempts INTEGER NOT NULL DEFAULT 0,
          failed_at INTEGER, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, PRIMARY KEY (task, ref)
        ) STRICT, WITHOUT ROWID`,
        `CREATE INDEX __scheduled_task_by_due_at ON __scheduled_task (due_at) WHERE due_at IS NOT NULL`,
        `CREATE INDEX __scheduled_task_by_failed_at ON __scheduled_task (failed_at) WHERE failed_at IS NOT NULL`,
        `CREATE INDEX __scheduled_task_ended_by_failed_at ON __scheduled_task (failed_at)
          WHERE failed_at IS NOT NULL AND due_at IS NULL`,
        `INSERT INTO __scheduled_task VALUES
          ('ok', 'once', ${String(T0 + MINUTE)}, NULL, 0, NULL, ${String(T0)}, ${String(T0)}),
          ('flaky', 'retried', ${String(T0 + MINUTE)}, NULL, 1, NULL, ${String(T0)}, ${String(T0)}),
          ('ok', 'repeats', ${String(T0 + 5 * MINUTE)}, '*/5 * * * *', 0, NULL, ${String(T0)}, ${String(T0)})`,
      ]) {
        state.storage.sql.exec(statement);
      }
      state.storage.kv.put('__scheduled_task.failed_checked_at', T0);
      await state.storage.setAlarm(T0 + MINUTE);
    });
    await evictDurableObject(stub);
    for (const at of [MINUTE, 5 * MINUTE, 10 * MINUTE]) {
      expect(await inObject(stub, (_instance, state) => state.storage.getAlarm())).toBe(T0 + at);
      vi.setSystemTime(T0 + at);
      expect(await runDurableObjectAlarm(stub)).toBe(true);
    }
    expect(journal.map((entry) => [entry.at - T0, entry.ref, entry.attempt])).toEqual([
      [MINUTE, 'retried', 2],
      [MINUTE, 'once', 1],
      [5 * MINUTE, 'repeats', 1],
      [10 * MINUTE, 'repeats', 1],
    ]);
  });

  it('a cancelTask() on an object without the table writes nothing and creates nothing', async () => {
    const stub = freshObject();
    const written = await inObject(stub, async (instance, state) => {
      const sql = spyOnSql(state);
      await instance.scheduler.cancelTask('ok', { ref: 'a' });
      await instance.scheduler.cancelTask('ok');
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
    expect(journal.map((entry) => [entry.task, entry.ref])).toEqual([['ok', undefined]]);
  });
});
