/**
 * Scope "row costs": a task that runs once costs 2 rows written to schedule, the row and
 * its index row, and 3 more to fire and delete. Counted from each statement cursor's `rowsWritten`, the figure
 * Cloudflare bills.
 */
import { runDurableObjectAlarm } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { MINUTE, T0, freshObject, inObject, spyOnSql, startClock, stopClock } from './helpers.ts';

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
});
