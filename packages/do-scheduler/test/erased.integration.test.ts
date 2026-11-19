/**
 * Scope "erased": an alarm that reaches an object whose table was erased finds no table, ends with no
 * alarm and does not throw, whether the object got a fresh scheduler with the erase or still holds the old one.
 */
import { runDurableObjectAlarm } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { EARLIEST_SQL } from '../src/queries.js';
import { MINUTE, T0, freshObject, inObject, startClock, stopClock, userTables } from './helpers.ts';

beforeEach(startClock);
afterEach(() => {
  vi.restoreAllMocks();
  stopClock();
});

describe('erased', () => {
  it('a stray alarm after an erase with a fresh scheduler ends with no alarm and creates nothing', async () => {
    const stub = freshObject();
    await stub.schedule('ok', { ref: 'a', at: T0 + 5 * MINUTE });
    await stub.erase();
    await inObject(stub, (_instance, state) => state.storage.setAlarm(T0));
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    await inObject(stub, async (_instance, state) => {
      expect(await state.storage.getAlarm()).toBeNull();
      expect(userTables(state)).toEqual([]);
    });
  });

  it('a stray alarm on the scheduler that knew the table logs the failure, ends with no alarm and creates nothing', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const stub = freshObject();
    await stub.schedule('ok', { ref: 'a', at: T0 + 5 * MINUTE });
    await inObject(stub, async (_instance, state) => {
      await state.storage.deleteAll();
      await state.storage.setAlarm(T0);
    });
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    expect(errors.mock.calls.map(([line]) => (line as { event: string }).event)).toEqual([
      'scheduler_run_failed',
    ]);
    await inObject(stub, async (_instance, state) => {
      expect(await state.storage.getAlarm()).toBeNull();
      expect(userTables(state)).toEqual([]);
    });
  });

  it('a run whose end cannot read the next due time sets a retry alarm; one that cannot set the alarm logs it; neither throws', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const stub = freshObject();
    await stub.schedule('ok', { ref: 'a', at: T0 + 5 * MINUTE });
    await inObject(stub, async (instance, state) => {
      const exec = state.storage.sql.exec.bind(state.storage.sql);
      const sql = vi
        .spyOn(state.storage.sql, 'exec')
        .mockImplementation((query: string, ...bindings: unknown[]) => {
          if (query === EARLIEST_SQL) {
            throw new Error('earliest read failed');
          }
          return exec(query, ...bindings);
        });
      await expect(instance.scheduler.alarm()).resolves.toBeUndefined();
      // The rows may still be armed: the alarm is set for a retry, not deleted.
      expect(await state.storage.getAlarm()).toBe(T0 + MINUTE);
      sql.mockRestore();
      vi.spyOn(state.storage, 'setAlarm').mockRejectedValue(new Error('setAlarm failed'));
      await expect(instance.scheduler.alarm()).resolves.toBeUndefined();
    });
    expect(errors.mock.calls.map(([line]): unknown => line)).toEqual([
      expect.objectContaining({ event: 'scheduler_run_failed', error: 'earliest read failed' }),
      expect.objectContaining({ event: 'scheduler_run_failed', error: 'setAlarm failed' }),
    ]);
  });
});
