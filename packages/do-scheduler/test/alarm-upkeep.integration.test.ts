/**
 * Scope "alarm upkeep": the scheduler calls `setAlarm()` only when its time may change. A run ends by setting the
 * alarm to the earliest `due_at`, or deleting it; nothing in a run sets it before then. `runDurableObjectAlarm` runs
 * `alarm()` inside a fetch, so these rows test a run, not an alarm wake.
 */
import { evictDurableObject, runDurableObjectAlarm } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MockInstance } from 'vitest';

import { createScheduler } from '../src/index.js';
import type { Scheduler } from '../src/index.js';
import { gate, journal, strayTicks } from './fixture/worker.ts';
import type { ScheduledObject } from './fixture/worker.ts';
import { MINUTE, T0, freshObject, inObject, rows, startClock, stopClock } from './helpers.ts';
import type { Stub } from './helpers.ts';

beforeEach(startClock);
afterEach(stopClock);

interface AlarmSpies {
  set: MockInstance<DurableObjectStorage['setAlarm']>;
  get: MockInstance<DurableObjectStorage['getAlarm']>;
  remove: MockInstance<DurableObjectStorage['deleteAlarm']>;
}

/** Spies on the object's alarm calls; they stay on its storage until the object is evicted. */
function spyOnAlarm(stub: Stub): Promise<AlarmSpies> {
  return inObject(stub, (_instance, state) => ({
    set: vi.spyOn(state.storage, 'setAlarm'),
    get: vi.spyOn(state.storage, 'getAlarm'),
    remove: vi.spyOn(state.storage, 'deleteAlarm'),
  }));
}

function alarmOf(stub: Stub): Promise<number | null> {
  return inObject(stub, (_instance, state) => state.storage.getAlarm());
}

describe('alarm upkeep', () => {
  it('a run makes exactly one setAlarm, at its end, to the next armed row', async () => {
    const stub = freshObject();
    await stub.schedule('ok', { ref: 'now', at: T0 });
    await stub.schedule('ok', { ref: 'later', at: T0 + 5 * MINUTE });
    const spies = await spyOnAlarm(stub);
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    expect(spies.set.mock.calls).toEqual([[T0 + 5 * MINUTE]]);
    expect(await alarmOf(stub)).toBe(T0 + 5 * MINUTE);
  });

  it('a caller RPC concurrent with a run makes no setAlarm; the run ends on the earliest due_at', async () => {
    gate.open = false;
    const stub = freshObject();
    await stub.schedule('slow', { ref: 'r', at: T0 });
    await stub.schedule('ok', { ref: 'later', at: T0 + 10 * MINUTE });
    const spies = await spyOnAlarm(stub);
    const run = runDurableObjectAlarm(stub);
    // Polled from the test's side: a promise the object resolves would resume the test inside the object's context.
    await vi.waitFor(() => expect(journal.map((entry) => entry.task)).toEqual(['slow']));
    // The helper deleted the fired alarm before the run began; the calls below must add no deletion of their own.
    const removedBefore = spies.remove.mock.calls.length;
    await stub.schedule('ok', { ref: 'during', at: T0 + 2 * MINUTE });
    await stub.cancel('ok', { ref: 'later' });
    expect(spies.set).not.toHaveBeenCalled();
    expect(spies.remove).toHaveBeenCalledTimes(removedBefore);
    gate.open = true;
    expect(await run).toBe(true);
    expect(spies.set.mock.calls).toEqual([[T0 + 2 * MINUTE]]);
    expect(await alarmOf(stub)).toBe(T0 + 2 * MINUTE);
  });

  it("a handler's scheduleTask() is armed by the run's end, which sets the alarm once", async () => {
    const stub = freshObject();
    await stub.schedule('arm', { ref: 'r', at: T0 });
    const spies = await spyOnAlarm(stub);
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    expect(spies.set.mock.calls).toEqual([[T0 + 5 * MINUTE]]);
    expect(await alarmOf(stub)).toBe(T0 + 5 * MINUTE);
  });

  it('a run that drains the table deletes the alarm, so no spurious wake follows', async () => {
    const stub = freshObject();
    await stub.schedule('ok', { ref: 'only', at: T0 });
    const spies = await spyOnAlarm(stub);
    // Called directly, the run starts with the alarm still set, as the platform's helper would have removed it:
    // only the run's end can clear it.
    await inObject(stub, (instance) => instance.alarm());
    expect(journal.map((entry) => entry.ref)).toEqual(['only']);
    expect(spies.set).not.toHaveBeenCalled();
    expect(spies.remove).toHaveBeenCalledTimes(1);
    expect(await alarmOf(stub)).toBeNull();
    expect(await runDurableObjectAlarm(stub)).toBe(false);
  });

  it('scheduleTask() reads the alarm at each call and re-arms only for an earlier time', async () => {
    const stub = freshObject();
    const spies = await spyOnAlarm(stub);
    await stub.schedule('ok', { ref: 'a', at: T0 + 10 * MINUTE });
    await stub.schedule('ok', { ref: 'b', at: T0 + 5 * MINUTE });
    await stub.schedule('ok', { ref: 'c', at: T0 + 20 * MINUTE });
    await stub.schedule('ok', { ref: 'b', at: T0 + 30 * MINUTE });
    await stub.schedule('ok', { ref: 'd', at: T0 + 5 * MINUTE });
    expect(spies.get).toHaveBeenCalledTimes(5);
    expect(spies.set.mock.calls).toEqual([[T0 + 10 * MINUTE], [T0 + 5 * MINUTE]]);
  });

  it('cancelTask() re-arms only when its row held the alarm, and deletes the alarm with the last armed row', async () => {
    const stub = freshObject();
    await stub.schedule('ok', { ref: 'a', at: T0 + 5 * MINUTE });
    await stub.schedule('ok', { ref: 'b', at: T0 + 10 * MINUTE });
    await stub.schedule('ok', { ref: 'c', at: T0 + 10 * MINUTE });
    const spies = await spyOnAlarm(stub);
    await stub.cancel('ok', { ref: 'b' });
    await stub.cancel('ok', { ref: 'missing' });
    expect(spies.set).not.toHaveBeenCalled();
    await stub.cancel('ok', { ref: 'a' });
    expect(spies.set.mock.calls).toEqual([[T0 + 10 * MINUTE]]);
    await stub.cancel('ok', { ref: 'c' });
    expect(spies.remove).toHaveBeenCalledTimes(1);
    expect(await alarmOf(stub)).toBeNull();
  });

  it.each([
    ['scheduleTask()', (stub: Stub) => stub.schedule('ok', { ref: 'new', at: T0 + 20 * MINUTE })],
    ['cancelTask()', (stub: Stub) => stub.cancel('ok', { ref: 'missing' })],
  ])(
    'a %s outside a run that finds no alarm while rows are armed re-arms to the earliest due_at',
    async (_, call) => {
      const stub = freshObject();
      await stub.schedule('ok', { ref: 'a', at: T0 + 5 * MINUTE });
      await stub.schedule('ok', { ref: 'b', at: T0 + 10 * MINUTE });
      await inObject(stub, (_instance, state) => state.storage.deleteAlarm());
      await evictDurableObject(stub);
      const spies = await spyOnAlarm(stub);
      await call(stub);
      expect(spies.set.mock.calls).toEqual([[T0 + 5 * MINUTE]]);
      expect(await alarmOf(stub)).toBe(T0 + 5 * MINUTE);
    },
  );

  it.each([
    [
      'scheduleTask()',
      (instance: ScheduledObject) =>
        instance.scheduler.scheduleTask('ok', { ref: 'new', at: T0 + 20 * MINUTE }),
      T0 + 5 * MINUTE,
    ],
    [
      'cancelTask()',
      (instance: ScheduledObject) => instance.scheduler.cancelTask('ok', { ref: 'a' }),
      T0 + 10 * MINUTE,
    ],
  ])(
    'a %s whose alarm read a run overtakes leaves the alarm to the run',
    async (_, call, runEnd) => {
      const stub = freshObject();
      await stub.schedule('ok', { ref: 'a', at: T0 + 5 * MINUTE });
      await stub.schedule('ok', { ref: 'b', at: T0 + 10 * MINUTE });
      await evictDurableObject(stub);
      const set = await inObject(stub, async (instance, state) => {
        const set = vi.spyOn(state.storage, 'setAlarm');
        let run: Promise<void> | undefined;
        // The run starts while the call awaits its alarm read, as a concurrent alarm would.
        vi.spyOn(state.storage, 'getAlarm').mockImplementationOnce(() => {
          run = instance.scheduler.alarm();
          return Promise.resolve(null);
        });
        await call(instance);
        await run;
        return set.mock.calls;
      });
      // Only the run's end set the alarm, to the earliest armed row; the call, finding a run in progress, did not.
      expect(set).toEqual([[runEnd]]);
    },
  );

  it.each([
    [
      'scheduleTask()',
      (scheduler: Scheduler<'hold' | 'ok'>) =>
        scheduler.scheduleTask('ok', { ref: 'new', at: T0 + 20 * MINUTE }),
      [[T0 + 20 * MINUTE]],
    ],
    [
      'cancelTask()',
      (scheduler: Scheduler<'hold' | 'ok'>) => scheduler.cancelTask('ok', { ref: 'missing' }),
      [],
    ],
  ])(
    'a %s whose alarm read resolves while a run is in flight leaves the alarm to the run',
    async (_, call, sets) => {
      const stub = freshObject();
      const result = await inObject(stub, async (_instance, state) => {
        let finishRead: (at: number | null) => void = () => undefined;
        let pending: Promise<void> = Promise.resolve();
        const tasks = {
          // Holds the run open until the call's alarm read has resolved and the call has returned.
          hold: {
            run: async () => {
              finishRead(null);
              await pending;
            },
          },
          ok: { run: () => undefined },
        };
        await createScheduler(state, tasks).scheduleTask('hold', { at: T0 });
        // A scheduler with fresh memory, as a new wake builds one: its first call reads the alarm.
        const scheduler = createScheduler(state, tasks);
        let run: Promise<void> = Promise.resolve();
        vi.spyOn(state.storage, 'getAlarm').mockImplementationOnce(() => {
          run = scheduler.alarm();
          return new Promise((resolve) => {
            finishRead = resolve;
          });
        });
        const set = vi.spyOn(state.storage, 'setAlarm');
        pending = call(scheduler);
        await pending;
        await run;
        return set.mock.calls;
      });
      // Only the run's end touched the alarm; the call, resuming while the run was in flight, did not.
      expect(result).toEqual(sets);
    },
  );

  it('an alarm read that a whole run overtakes does not replace the time the run set', async () => {
    const stub = freshObject();
    await stub.schedule('ok', { ref: 'a', at: T0 + 5 * MINUTE });
    await evictDurableObject(stub);
    const result = await inObject(stub, async (instance, state) => {
      const set = vi.spyOn(state.storage, 'setAlarm');
      // The run starts and ends while scheduleTask() awaits its alarm read, which then returns a stale time.
      vi.spyOn(state.storage, 'getAlarm').mockImplementationOnce(async () => {
        await instance.scheduler.alarm();
        return T0 + 60 * MINUTE;
      });
      await instance.scheduler.scheduleTask('ok', { ref: 'b', at: T0 + 20 * MINUTE });
      return { set: set.mock.calls, alarm: await state.storage.getAlarm() };
    });
    expect(result.set).toEqual([[T0 + 5 * MINUTE]]);
    expect(result.alarm).toBe(T0 + 5 * MINUTE);
  });

  it('concurrent scheduleTask() calls below the alarm end with the alarm at the earliest, set once', async () => {
    const stub = freshObject();
    await stub.schedule('ok', { ref: 'far', at: T0 + 60 * MINUTE });
    const result = await inObject(stub, async (instance, state) => {
      const set = vi.spyOn(state.storage, 'setAlarm');
      await Promise.all([
        instance.scheduler.scheduleTask('ok', { ref: 'a', at: T0 + MINUTE }),
        instance.scheduler.scheduleTask('ok', { ref: 'b', at: T0 + 30 * MINUTE }),
      ]);
      return { set: set.mock.calls, alarm: await state.storage.getAlarm() };
    });
    expect(result.set).toEqual([[T0 + MINUTE]]);
    expect(result.alarm).toBe(T0 + MINUTE);
  });

  it('a failed alarm write leaves the time unknown, so the next call reads it and sets it from the table', async () => {
    const stub = freshObject();
    await stub.schedule('ok', { ref: 'far', at: T0 + 60 * MINUTE });
    const result = await inObject(stub, async (instance, state) => {
      vi.spyOn(state.storage, 'setAlarm').mockRejectedValueOnce(new Error('setAlarm failed'));
      await expect(
        instance.scheduler.scheduleTask('ok', { ref: 'a', at: T0 + MINUTE }),
      ).rejects.toThrow('setAlarm failed');
      const get = vi.spyOn(state.storage, 'getAlarm');
      await instance.scheduler.scheduleTask('ok', { ref: 'b', at: T0 + 2 * MINUTE });
      return { reads: get.mock.calls.length, alarm: await state.storage.getAlarm() };
    });
    // The second scheduleTask() reads the alarm again, and re-arms it to the earliest row, the first scheduleTask()'s.
    expect(result.reads).toBe(1);
    expect(result.alarm).toBe(T0 + MINUTE);
  });

  it('a repair rolled back with its transaction is made again by the next call, whatever its time', async () => {
    const stub = freshObject();
    await stub.schedule('ok', { ref: 'far', at: T0 + 60 * MINUTE });
    const alarms = await inObject(stub, async ({ scheduler }, state) => {
      const { storage } = state;
      vi.spyOn(storage, 'setAlarm').mockRejectedValueOnce(new Error('setAlarm failed'));
      await expect(scheduler.scheduleTask('ok', { ref: 'a', at: T0 + MINUTE })).rejects.toThrow(
        'setAlarm failed',
      );
      let repaired: number | null = null;
      await expect(
        storage.transaction(async () => {
          await scheduler.scheduleTask('ok', { ref: 'lost', at: T0 + 90 * MINUTE });
          repaired = await storage.getAlarm();
          throw new Error('rolled back');
        }),
      ).rejects.toThrow('rolled back');
      const rolledBack = await storage.getAlarm();
      await scheduler.scheduleTask('ok', { ref: 'b', at: T0 + 90 * MINUTE });
      return { repaired, rolledBack, last: await storage.getAlarm() };
    });
    expect(alarms).toEqual({
      repaired: T0 + MINUTE,
      rolledBack: T0 + 60 * MINUTE,
      last: T0 + MINUTE,
    });
  });

  it('a failed alarm read leaves the alarm for repair, so the next call sets it from the table', async () => {
    const stub = freshObject();
    await stub.schedule('ok', { ref: 'far', at: T0 + 60 * MINUTE });
    await evictDurableObject(stub);
    const result = await inObject(stub, async (instance, state) => {
      vi.spyOn(state.storage, 'getAlarm').mockRejectedValueOnce(new Error('getAlarm failed'));
      await expect(
        instance.scheduler.scheduleTask('ok', { ref: 'near', at: T0 + 10 * MINUTE }),
      ).rejects.toThrow('getAlarm failed');
      // Later than the alarm: only the repair, not this row's own time, can bring the alarm to `near`.
      await instance.scheduler.scheduleTask('ok', { ref: 'other', at: T0 + 90 * MINUTE });
      return state.storage.getAlarm();
    });
    expect(result).toBe(T0 + 10 * MINUTE);
  });

  it('after a failed alarm write, a cancelTask() of a row that never held the alarm sets it from the table', async () => {
    const stub = freshObject();
    await stub.schedule('ok', { ref: 'far', at: T0 + 60 * MINUTE });
    await stub.schedule('ok', { ref: 'other', at: T0 + 90 * MINUTE });
    const alarm = await inObject(stub, async (instance, state) => {
      vi.spyOn(state.storage, 'setAlarm').mockRejectedValueOnce(new Error('setAlarm failed'));
      await expect(
        instance.scheduler.scheduleTask('ok', { ref: 'a', at: T0 + MINUTE }),
      ).rejects.toThrow('setAlarm failed');
      await instance.scheduler.cancelTask('ok', { ref: 'other' });
      return state.storage.getAlarm();
    });
    expect(alarm).toBe(T0 + MINUTE);
  });

  it("a handler's un-awaited scheduleTask() that lands during the run's end is armed, wherever it lands", async () => {
    const missed: number[] = [];
    const duringWrite: number[] = [];
    for (let ticks = 0; ticks < 16; ticks++) {
      strayTicks.n = ticks;
      const stub = freshObject();
      await stub.schedule('stray', { ref: 'r', at: T0 });
      await evictDurableObject(stub);
      const state = await inObject(stub, async (instance, objectState) => {
        // The run drains the table, so its end deletes the alarm: note whether the call lands while that is pending.
        const storage = objectState.storage;
        const remove = storage.deleteAlarm.bind(storage);
        let removing = false;
        vi.spyOn(storage, 'deleteAlarm').mockImplementation(async (...args) => {
          removing = true;
          try {
            await remove(...args);
          } finally {
            removing = false;
          }
        });
        strayTicks.onLand = () => {
          if (removing) {
            duringWrite.push(ticks);
          }
        };
        await instance.scheduler.alarm();
        for (let tick = 0; tick < 4 * strayTicks.n + 50; tick++) {
          await Promise.resolve();
        }
        const armed = rows(objectState).flatMap((row) => (row.due_at === null ? [] : [row.due_at]));
        return { alarm: await objectState.storage.getAlarm(), armed };
      });
      if (state.armed.length !== 1 || state.alarm !== state.armed[0]) {
        missed.push(ticks);
      }
    }
    strayTicks.onLand = undefined;
    // At least one landing fell inside the end's write, the window the run's end must cover.
    expect(duringWrite).not.toEqual([]);
    expect(missed).toEqual([]);
  });
});
