/**
 * Scope "row costs": a task that runs once costs 2 rows written to schedule, the row and its index row, and 3 more to
 * fire and delete, 4 on its last attempt; a repeating task costs 2 to schedule and 4 to fire; a last attempt that
 * fails writes 3. Counted from each statement cursor's `rowsWritten` as workerd reports it.
 */
import { runDurableObjectAlarm } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  MINUTE,
  T0,
  freshObject,
  inObject,
  rows,
  spyOnSql,
  startClock,
  stopClock,
} from './helpers.ts';

beforeEach(startClock);
afterEach(stopClock);

describe('row costs', () => {
  it('scheduling a task that runs once writes 2 rows; firing and deleting it, 3', async () => {
    const stub = freshObject();
    // Creates the table, so the counts below are the task's own.
    await stub.schedule('ok', { ref: 'later', at: T0 + 10 * MINUTE });
    const sql = await inObject(stub, async (instance, state) => {
      const sql = spyOnSql(state);
      await instance.scheduler.schedule('ok', { ref: 'now', at: T0 });
      expect(sql.written()).toBe(2);
      sql.exec.mockClear();
      return sql;
    });
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    // The write-ahead update moves `due_at`: the row and its index row, 2. The delete reports 1: workerd's
    // `rowsWritten` counts no index row for a delete.
    expect(sql.written()).toBe(3);
    sql.exec.mockRestore();
  });

  it('a last attempt that fails writes 3 rows', async () => {
    const stub = freshObject();
    await stub.schedule('ok', { ref: 'later', at: T0 + 10 * MINUTE });
    await stub.schedule('doomed', { ref: 'now', at: T0 });
    const sql = await inObject(stub, (_instance, state) => spyOnSql(state));
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    // The row, and its entries in the two failed-row indexes. Leaving the `due_at` index counts no row.
    expect(sql.written()).toBe(3);
    sql.exec.mockRestore();
  });

  it('firing and deleting a task on its last attempt writes 4 rows', async () => {
    const stub = freshObject();
    await stub.schedule('ok', { ref: 'later', at: T0 + 10 * MINUTE });
    await stub.schedule('flaky', { ref: 'now', at: T0 });
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    vi.setSystemTime(T0 + MINUTE);
    const sql = await inObject(stub, (_instance, state) => spyOnSql(state));
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    // The write-ahead marks the row failed: the row and its two failed-row index entries, 3. The delete reports 1.
    expect(sql.written()).toBe(4);
    sql.exec.mockRestore();
    await inObject(stub, (_instance, state) => {
      expect(rows(state).map((row) => row.ref)).toEqual(['later']);
    });
  });

  it('scheduling a task again in place writes 2 rows too', async () => {
    const stub = freshObject();
    await stub.schedule('ok', { ref: 'r', at: T0 + 10 * MINUTE });
    await inObject(stub, async (instance, state) => {
      const sql = spyOnSql(state);
      await instance.scheduler.schedule('ok', { ref: 'r', at: T0 + 20 * MINUTE });
      expect(sql.written()).toBe(2);
      sql.exec.mockRestore();
    });
  });

  it('scheduling a repeating task writes 2 rows; each firing, 4', async () => {
    const stub = freshObject();
    await stub.schedule('ok', { ref: 'later', at: T0 + 60 * MINUTE });
    const sql = await inObject(stub, async (instance, state) => {
      const sql = spyOnSql(state);
      await instance.scheduler.schedule('ok', { ref: 'every', cron: '*/5 * * * *' });
      expect(sql.written()).toBe(2);
      sql.exec.mockClear();
      return sql;
    });
    for (const at of [T0 + 5 * MINUTE, T0 + 10 * MINUTE]) {
      vi.setSystemTime(at);
      expect(await runDurableObjectAlarm(stub)).toBe(true);
      // The write-ahead update and the move to the next match each change `due_at`: the row and its index row, 2
      // each.
      expect(sql.written()).toBe(4);
      sql.exec.mockClear();
    }
    sql.exec.mockRestore();
  });
});
