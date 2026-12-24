/**
 * Scope "erased": an alarm that reaches an object whose table was erased finds no table, ends with no
 * alarm and logs no error, whether the object got a fresh scheduler with the erase, still holds the old one, or was
 * emptied by the task itself.
 */
import { runDurableObjectAlarm } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createScheduler } from '../src/index.js';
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

  it('a stray alarm on the scheduler that held a task before the erase ends with no alarm, no error and no table', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const stub = freshObject();
    await stub.schedule('ok', { ref: 'a', at: T0 + 5 * MINUTE });
    await inObject(stub, async (_instance, state) => {
      await state.storage.deleteAll();
      await state.storage.setAlarm(T0);
    });
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    expect(errors).not.toHaveBeenCalled();
    await inObject(stub, async (_instance, state) => {
      expect(await state.storage.getAlarm()).toBeNull();
      expect(userTables(state)).toEqual([]);
    });
  });

  it.each([
    ['succeeds', undefined],
    ['fails', new Error('fails after emptying the storage')],
  ])(
    'a task that empties the storage and then %s logs no error, ends the run, and a task can be scheduled after it',
    async (_, failure) => {
      const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const warnings = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      await inObject(freshObject(), async (_instance, state) => {
        const ran: string[] = [];
        const scheduler = createScheduler(state, {
          empty: {
            run: async () => {
              ran.push('empty');
              await state.storage.deleteAll();
              if (failure !== undefined) {
                throw failure;
              }
            },
          },
          behind: {
            run: () => {
              ran.push('behind');
            },
          },
        });
        await scheduler.scheduleTask('empty', { at: T0 - 1 });
        await scheduler.scheduleTask('behind', { at: T0 });
        await scheduler.alarm();
        expect(ran).toEqual(['empty']);
        expect(userTables(state)).toEqual([]);
        expect(await state.storage.getAlarm()).toBeNull();

        await scheduler.scheduleTask('behind', { at: T0 + MINUTE });
        expect(await state.storage.getAlarm()).toBe(T0 + MINUTE);
        vi.setSystemTime(T0 + MINUTE);
        await scheduler.alarm();
        expect(ran).toEqual(['empty', 'behind']);
      });
      expect(errors).not.toHaveBeenCalled();
      expect(warnings).toHaveBeenCalledTimes(failure === undefined ? 0 : 1);
    },
  );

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
