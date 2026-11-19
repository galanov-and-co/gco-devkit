/**
 * Scope "alarm upkeep": the scheduler reads the alarm once per wake and calls `setAlarm()` only when
 * its time changes. A run ends by setting the alarm to the earliest `due_at`, or deleting it; nothing in a run sets
 * it before then. `runDurableObjectAlarm` runs `alarm()` inside a fetch, so these rows test a run, not an alarm wake.
 */
import { evictDurableObject, runDurableObjectAlarm } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MockInstance } from 'vitest';

import { gate, journal } from './fixture/worker.ts';
import type { ScheduledObject } from './fixture/worker.ts';
import { MINUTE, T0, freshObject, inObject, startClock, stopClock } from './helpers.ts';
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

  it("a handler's schedule() is armed by the run's end, which sets the alarm once", async () => {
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

  it('schedule() reads the alarm once per wake and re-arms only for an earlier time', async () => {
    const stub = freshObject();
    const spies = await spyOnAlarm(stub);
    await stub.schedule('ok', { ref: 'a', at: T0 + 10 * MINUTE });
    await stub.schedule('ok', { ref: 'b', at: T0 + 5 * MINUTE });
    await stub.schedule('ok', { ref: 'c', at: T0 + 20 * MINUTE });
    await stub.schedule('ok', { ref: 'b', at: T0 + 30 * MINUTE });
    expect(spies.get).toHaveBeenCalledTimes(1);
    expect(spies.set.mock.calls).toEqual([[T0 + 10 * MINUTE], [T0 + 5 * MINUTE]]);
  });

  it('cancel() re-arms only when its row held the alarm, and deletes the alarm with the last armed row', async () => {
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
    ['schedule()', (stub: Stub) => stub.schedule('ok', { ref: 'new', at: T0 + 20 * MINUTE })],
    ['cancel()', (stub: Stub) => stub.cancel('ok', { ref: 'missing' })],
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
      'schedule()',
      (instance: ScheduledObject) =>
        instance.scheduler.schedule('ok', { ref: 'new', at: T0 + 20 * MINUTE }),
      T0 + 5 * MINUTE,
    ],
    [
      'cancel()',
      (instance: ScheduledObject) => instance.scheduler.cancel('ok', { ref: 'a' }),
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

  it('an alarm read that a whole run overtakes does not replace the time the run set', async () => {
    const stub = freshObject();
    await stub.schedule('ok', { ref: 'a', at: T0 + 5 * MINUTE });
    await evictDurableObject(stub);
    const result = await inObject(stub, async (instance, state) => {
      const set = vi.spyOn(state.storage, 'setAlarm');
      // The run starts and ends while schedule() awaits its alarm read, which then returns a stale time.
      vi.spyOn(state.storage, 'getAlarm').mockImplementationOnce(async () => {
        await instance.scheduler.alarm();
        return T0 + 60 * MINUTE;
      });
      await instance.scheduler.schedule('ok', { ref: 'b', at: T0 + 20 * MINUTE });
      return { set: set.mock.calls, alarm: await state.storage.getAlarm() };
    });
    expect(result.set).toEqual([[T0 + 5 * MINUTE]]);
    expect(result.alarm).toBe(T0 + 5 * MINUTE);
  });

  it('concurrent schedule() calls below the alarm end with the alarm at the earliest, set once', async () => {
    const stub = freshObject();
    await stub.schedule('ok', { ref: 'far', at: T0 + 60 * MINUTE });
    const result = await inObject(stub, async (instance, state) => {
      const set = vi.spyOn(state.storage, 'setAlarm');
      await Promise.all([
        instance.scheduler.schedule('ok', { ref: 'a', at: T0 + MINUTE }),
        instance.scheduler.schedule('ok', { ref: 'b', at: T0 + 30 * MINUTE }),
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
        instance.scheduler.schedule('ok', { ref: 'a', at: T0 + MINUTE }),
      ).rejects.toThrow('setAlarm failed');
      const get = vi.spyOn(state.storage, 'getAlarm');
      await instance.scheduler.schedule('ok', { ref: 'b', at: T0 + 2 * MINUTE });
      return { reads: get.mock.calls.length, alarm: await state.storage.getAlarm() };
    });
    // The second schedule() reads the alarm again, and re-arms it to the earliest row, the first schedule()'s.
    expect(result.reads).toBe(1);
    expect(result.alarm).toBe(T0 + MINUTE);
  });
});
