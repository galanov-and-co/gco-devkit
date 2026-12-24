/**
 * Scope "failed": the daily failed-task step rides on an alarm run's end, a `scheduleTask()` or a
 * `cancelTask()`, at most once a day per object. It never arms the alarm and never creates the table; it logs the failed
 * tasks and deletes failed rows past 30 days.
 */
import { evictDurableObject, runDurableObjectAlarm } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MockInstance } from 'vitest';

import { DAY_MS } from '../src/failed.js';
import { DELETE_FAILED_SQL, FAILED_COUNT_SQL, FAILED_LIST_SQL } from '../src/queries.js';
import { FAILED_CHECKED_KEY } from '../src/table.js';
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
import type { Stub } from './helpers.ts';

let warnings: MockInstance<typeof console.warn>;

beforeEach(() => {
  startClock();
  warnings = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
  stopClock();
});

/** The daily step's log lines so far. */
interface DailyLine {
  event: string;
  count: number;
  oldestFailedAt: number;
  tasks: string;
}

function dailyLines(): DailyLine[] {
  return warnings.mock.calls
    .map(([line]) => line as DailyLine)
    .filter((line) => line.event === 'scheduler_failed_tasks');
}

/** An object holding one failed task, `doomed` for `ref`, failed at the current fake time. */
async function withFailedTask(ref: string): Promise<Stub> {
  const stub = freshObject();
  await stub.schedule('doomed', { ref, at: Date.now() });
  expect(await runDurableObjectAlarm(stub)).toBe(true);
  return stub;
}

describe('failed', () => {
  it('a new table does not run the step until a day has passed', async () => {
    const stub = await withFailedTask('a');
    await stub.cancel('ok', { ref: 'missing' });
    expect(dailyLines()).toEqual([]);
    await inObject(stub, (_instance, state) => {
      expect(state.storage.kv.get(FAILED_CHECKED_KEY)).toBe(T0);
    });
  });

  it.each([
    ['cancelTask()', (stub: Stub) => stub.cancel('ok', { ref: 'missing' }), []],
    [
      'scheduleTask()',
      (stub: Stub) => stub.schedule('ok', { ref: 'later', at: Date.now() + 60 * MINUTE }),
      // The scheduleTask()'s own arming; the step adds none.
      [[T0 + DAY_MS + 60 * MINUTE]],
    ],
  ])(
    'a %s a day later runs it once and logs the failed tasks; it never arms the alarm',
    async (_, call, ownArming) => {
      const stub = await withFailedTask('a');
      vi.setSystemTime(T0 + DAY_MS);
      const setAlarm = await inObject(stub, (_instance, state) =>
        vi.spyOn(state.storage, 'setAlarm'),
      );
      await call(stub);
      expect(dailyLines()).toEqual([
        {
          event: 'scheduler_failed_tasks',
          level: 'warn',
          count: 1,
          oldestFailedAt: T0,
          tasks: JSON.stringify([['doomed', 'a']]),
        },
      ]);
      expect(setAlarm.mock.calls).toEqual(ownArming);
      await call(stub);
      await evictDurableObject(stub);
      await call(stub);
      expect(dailyLines()).toHaveLength(1);
      vi.setSystemTime(T0 + 2 * DAY_MS);
      await call(stub);
      expect(dailyLines()).toHaveLength(2);
    },
  );

  it("runs at an alarm run's end", async () => {
    const stub = await withFailedTask('a');
    vi.setSystemTime(T0 + DAY_MS);
    await stub.schedule('ok', { ref: 'now', at: T0 + DAY_MS });
    expect(dailyLines()).toHaveLength(1);
    vi.setSystemTime(T0 + 2 * DAY_MS);
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    expect(dailyLines()).toHaveLength(2);
    expect(await inObject(stub, (_instance, state) => state.storage.getAlarm())).toBeNull();
  });

  it('deletes failed rows past 30 days and keeps newer ones', async () => {
    const stub = await withFailedTask('old');
    vi.setSystemTime(T0 + 20 * DAY_MS);
    await stub.schedule('doomed', { ref: 'newer', at: Date.now() });
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    vi.setSystemTime(T0 + 31 * DAY_MS);
    await stub.cancel('ok', { ref: 'missing' });
    await inObject(stub, (_instance, state) => {
      expect(rows(state).map((row) => row.ref)).toEqual(['newer']);
    });
  });

  it('never creates the table', async () => {
    const stub = freshObject();
    vi.setSystemTime(T0 + 40 * DAY_MS);
    await stub.cancel('ok');
    await inObject(stub, (_instance, state) => {
      expect(userTables(state)).toEqual([]);
      expect([...state.storage.kv.list()]).toEqual([]);
    });
    expect(dailyLines()).toEqual([]);
  });

  it('logs nothing on a day with no failed task', async () => {
    const stub = freshObject();
    await stub.schedule('ok', { ref: 'a', at: T0 + 10 * MINUTE });
    vi.setSystemTime(T0 + DAY_MS);
    await stub.cancel('ok', { ref: 'a' });
    expect(dailyLines()).toEqual([]);
    await inObject(stub, (_instance, state) => {
      expect(state.storage.kv.get(FAILED_CHECKED_KEY)).toBe(T0 + DAY_MS);
    });
  });

  it('runs at once on a table whose last run is not recorded', async () => {
    const stub = await withFailedTask('a');
    await inObject(stub, (_instance, state) => state.storage.kv.delete(FAILED_CHECKED_KEY));
    await evictDurableObject(stub);
    vi.setSystemTime(T0 + MINUTE);
    await stub.cancel('ok', { ref: 'missing' });
    expect(dailyLines()).toHaveLength(1);
    await inObject(stub, (_instance, state) => {
      expect(state.storage.kv.get(FAILED_CHECKED_KEY)).toBe(T0 + MINUTE);
    });
  });

  it('names the oldest 100 failed tasks in its one line and counts past them', async () => {
    const stub = freshObject();
    for (let index = 0; index < 101; index += 1) {
      await stub.schedule('doomed', { ref: `r${String(index).padStart(3, '0')}`, at: T0 });
    }
    // 50 handlers a wake: three wakes fail all 101.
    for (let wake = 0; wake < 3; wake += 1) {
      expect(await runDurableObjectAlarm(stub)).toBe(true);
    }
    vi.setSystemTime(T0 + DAY_MS);
    await stub.cancel('ok', { ref: 'missing' });
    const [line] = dailyLines();
    expect(line?.count).toBe(101);
    expect(JSON.parse(line?.tasks ?? '[]')).toHaveLength(100);
  });

  it('counts and lists the failed rows once each, and deletes only when the oldest is past 30 days', async () => {
    const stub = await withFailedTask('a');
    vi.setSystemTime(T0 + DAY_MS);
    const statements = await inObject(stub, async (instance, state) => {
      const sql = spyOnSql(state);
      await instance.scheduler.cancelTask('ok', { ref: 'missing' });
      const statements = sql.statements();
      sql.exec.mockRestore();
      return statements;
    });
    expect(statements.filter((statement) => statement === FAILED_COUNT_SQL)).toHaveLength(1);
    expect(statements.filter((statement) => statement === FAILED_LIST_SQL)).toHaveLength(1);
    expect(statements).not.toContain(DELETE_FAILED_SQL);
    expect(dailyLines()).toHaveLength(1);
  });
});
