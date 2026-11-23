/**
 * Scope "failed reads": `status()`, the daily step's list and the deletion of old failed rows read the same number of
 * rows however many armed rows the table holds.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { deleteFailedBefore, failedTasks } from '../src/queries.js';
import { TABLE } from '../src/table.js';
import { MINUTE, T0, freshObject, inObject, startClock, stopClock } from './helpers.ts';

beforeEach(startClock);
afterEach(stopClock);

const FEW = 1;
const MANY = 300;
/** Above what the failed rows and the status checks read, and far below `MANY`. */
const BOUND = 20;

async function readsWith(armed: number): Promise<Record<string, number>> {
  const stub = freshObject();
  await stub.schedule('ok', { ref: 'seed', at: T0 + 100 * MINUTE });
  return inObject(stub, async (instance, state) => {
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
        (sum, result) =>
          sum + (result.type === 'return' ? (result.value as SqlStorageCursor).rowsRead : 0),
        0,
      );
    };
    const reads = {
      status: await readBy(() => instance.scheduler.status()),
      list: await readBy(() => failedTasks(sql, 100)),
      deletion: await readBy(() => deleteFailedBefore(sql, T0 - 1500)),
    };
    exec.mockRestore();
    expect(failedTasks(sql, 100).oldest.map((task) => task.ref)).toEqual(['recent']);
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
});
