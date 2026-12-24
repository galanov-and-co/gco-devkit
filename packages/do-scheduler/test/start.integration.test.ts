/**
 * Scope "start": the object's start under real alarm dispatches. The pool's `runDurableObjectAlarm` runs inside a fetch,
 * so an alarm wake here is an alarm set, the object evicted and the runtime firing it, on the real clock.
 */
import { env } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  alarmHold,
  clearFaults,
  clearRecords,
  faults,
  guardOptions,
  journal,
  records,
} from './fixture/worker.ts';
import {
  alarmOf,
  capture,
  evicted,
  holdBindings,
  resetGuards,
  tripped,
  until,
} from './guard-helpers.ts';
import { freshObject, inObject, rows, userTables } from './helpers.ts';
import type { Stub } from './helpers.ts';

const FAR = 600_000;
let restoreBindings: () => void;

beforeEach(() => {
  journal.length = 0;
  resetGuards();
  restoreBindings = holdBindings();
});
afterEach(() => {
  restoreBindings();
  resetGuards();
  vi.restoreAllMocks();
});

const ran = (ref: string): number => journal.filter((entry) => entry.ref === ref).length;

/**
 * An object with a task due shortly and a later armed row, evicted so the runtime's alarm starts a new instance. A
 * set-up that outran the due time could have lost that wake's records, so it starts again on a new object with twice
 * the margin.
 */
async function armedAndEvicted(dueInMs = 500): Promise<{ next: Stub; later: number }> {
  for (let margin = dueInMs; margin <= 8 * dueInMs; margin *= 2) {
    const stub = freshObject();
    const due = Date.now() + margin;
    const later = due + FAR;
    await stub.schedule('ok', { ref: 'due', at: due });
    await stub.schedule('ok', { ref: 'later', at: later });
    const next = await evicted(stub);
    clearRecords();
    journal.length = 0;
    if (Date.now() < due) {
      return { next, later };
    }
    await inObject(next, (_instance, state) => state.storage.deleteAlarm());
  }
  throw new Error('armedAndEvicted: the set-up outran every margin');
}

/** An object whose alarm was deleted with rows armed, evicted: its next start marks the re-arm. */
async function unsetAndEvicted(): Promise<{ next: Stub; earliest: number }> {
  const stub = freshObject();
  const earliest = Date.now() + FAR;
  await stub.schedule('ok', { ref: 'a', at: earliest });
  await stub.schedule('ok', { ref: 'b', at: earliest + FAR });
  await inObject(stub, (_instance, state) => state.storage.deleteAlarm());
  const next = await evicted(stub);
  clearRecords();
  return { next, earliest };
}

describe('start', () => {
  it('while paused, an unset alarm with armed rows marks no re-arm', async () => {
    const stub = freshObject();
    await stub.schedule('ok', { ref: 'armed', at: Date.now() + FAR });
    await inObject(stub, (_instance, state) => state.storage.deleteAlarm());
    env.SCHEDULER_PAUSED = 'true';
    const next = await evicted(stub);
    expect(await inObject(next, (instance) => instance.scheduler.rearmPending)).toBe(false);
  });

  it('while tripped, an unset alarm with armed rows marks no re-arm', async () => {
    guardOptions.maxWakesPerHour = 1;
    const stub = freshObject();
    await tripped(stub, 1);
    await stub.schedule('ok', { ref: 'armed', at: Date.now() + FAR });
    expect(await alarmOf(stub)).toBeNull();
    const next = await evicted(stub);
    expect(await inObject(next, (instance) => instance.scheduler.rearmPending)).toBe(false);
  });

  it('a trip that cannot be read is logged, and scheduleTask() arms the one-minute retry, not its own time', async () => {
    const errors = capture('error');
    const stub = freshObject();
    await stub.touch();
    const next = await evicted(stub);
    faults.kvGet = new Error('disk');
    await inObject(next, (instance) =>
      instance.scheduler.scheduleTask('ok', { ref: 'held', at: Date.now() + FAR }),
    );
    clearFaults();
    expect(await alarmOf(next)).toBeLessThanOrEqual(Date.now() + 60_000);
    expect(errors.lines('scheduler_run_failed').map((line) => line.operation)).toContain(
      'breaker_read',
    );
    // This file runs on the real clock: the retry alarm would fire into a later test's records.
    await inObject(next, (_instance, state) => state.storage.deleteAlarm());
  });

  it('on an object with no table creates none and sets no alarm', async () => {
    const stub = freshObject();
    await stub.touch();
    await inObject(stub, async (_instance, state) => {
      expect(userTables(state)).toEqual([]);
      expect(await state.storage.getAlarm()).toBeNull();
    });
    expect(records.setAlarm).toEqual([]);
  });

  it('with the alarm at the earliest due_at and no trip to clear writes nothing and marks nothing', async () => {
    const stub = freshObject();
    const at = Date.now() + FAR;
    await stub.schedule('ok', { at });
    const stored = (state: DurableObjectState) => ({
      rows: rows(state),
      kv: [...state.storage.kv.list()],
    });
    const before = await inObject(stub, (_instance, state) => stored(state));
    const next = await evicted(stub);
    clearRecords();
    await next.touch();
    expect(await inObject(next, (_instance, state) => stored(state))).toEqual(before);
    expect(records.setAlarm).toEqual([]);
    expect(records.starts).toEqual([{ marked: false, pending: false }]);
    expect(await alarmOf(next)).toBe(at);
  });

  it('a start after a pause pulls a later alarm to the earliest due_at', async () => {
    const stub = freshObject();
    const far = Date.now() + 2 * FAR;
    const near = Date.now() + FAR / 2;
    await stub.schedule('ok', { ref: 'far', at: far });
    env.SCHEDULER_PAUSED = '1';
    let next = await evicted(stub);
    await next.schedule('ok', { ref: 'near', at: near });
    expect(await alarmOf(next)).toBe(far);
    delete env.SCHEDULER_PAUSED;
    next = await evicted(next);
    await next.touch();
    const alarm = await alarmOf(next);
    await inObject(next, (_instance, state) => state.storage.deleteAlarm());
    expect(alarm).toBe(near);
  });

  it('leaves an alarm already due to fire, though the earliest due_at is before it', async () => {
    const stub = freshObject();
    await stub.schedule('ok', { at: Date.now() + FAR });
    await inObject(stub, async (instance, state) => {
      state.storage.sql.exec('UPDATE __scheduled_task SET due_at = ?', Date.now() - 60_000);
      vi.spyOn(state.storage, 'getAlarm').mockResolvedValue(Date.now());
      expect(await instance.scheduler.start()).toBe(false);
      vi.restoreAllMocks();
      await state.storage.deleteAlarm();
    });
  });

  it('on a real dispatch the constructor reads null under the pool, so the rows below exercise the mark', async () => {
    await armedAndEvicted();
    await until(() => records.order.includes('run-end'));
    expect(records.order[0]).toBe('start:null:mark');
  });

  it('with no concurrent call, an alarm wake makes one setAlarm, at the run end, and the next call makes none', async () => {
    const { next, later } = await armedAndEvicted();
    await until(() => records.order.includes('run-end'));
    expect(records.setAlarm).toEqual(['run']);
    await next.touch();
    expect(records.setAlarm).toEqual(['run']);
    expect(await alarmOf(next)).toBe(later);
    expect(ran('due')).toBe(1);
  });

  it('the mark reads false in the due task and once alarm() has begun', async () => {
    await armedAndEvicted();
    await until(() => records.order.includes('run-end'));
    expect(records.starts[0]).toEqual({ marked: true, pending: true });
    expect(records.order).toContain('alarm:mark');
    expect(records.pendingInTask).toEqual([false]);
  });

  for (const entry of ['rpc', 'fetch', 'webSocket'] as const) {
    it(`a start finding the alarm unset sets none itself; the first ${entry} call re-arms and a second sets none`, async () => {
      const { next, earliest } = await unsetAndEvicted();
      const call = async (): Promise<void> => {
        if (entry === 'rpc') {
          await next.touch();
        } else if (entry === 'fetch') {
          await next.fetch('https://fixture/');
        } else {
          await inObject(next, (instance) => instance.webSocketMessage());
        }
      };
      await call();
      expect(records.starts).toEqual([{ marked: true, pending: true }]);
      expect(records.setAlarm).toEqual(['rearm']);
      expect(await alarmOf(next)).toBe(earliest);
      await call();
      expect(records.setAlarm).toEqual(['rearm']);
    });
  }

  it('the mark reads false inside the re-arm, and an assignment to rearmPending throws and changes nothing', async () => {
    const { next } = await unsetAndEvicted();
    await next.touch();
    expect(records.pendingAtSetAlarm).toEqual([false]);
    await inObject(next, (instance) => {
      const scheduler = instance.scheduler as { rearmPending: boolean };
      expect(() => {
        scheduler.rearmPending = true;
      }).toThrow(TypeError);
      expect(scheduler.rearmPending).toBe(false);
    });
  });

  it('the race, driven: start, two calls, alarm(); each due task runs once and the run ends at the later row', async () => {
    const { next, later } = await armedAndEvicted();
    alarmHold.on = true;
    try {
      await until(() => records.order.includes('alarm-held'), 20_000);
      await next.touch();
      await next.touch();
      alarmHold.on = false;
      await until(() => records.order.includes('run-end'));
      expect(records.order).toEqual([
        'start:null:mark',
        'alarm-held',
        'call:mark',
        'call:nomark',
        'alarm:nomark',
        'run-end',
      ]);
      expect(records.setAlarm).toEqual(['rearm', 'run']);
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(ran('due')).toBe(1);
      expect(await alarmOf(next)).toBe(later);
    } finally {
      alarmHold.on = false;
    }
  });
});
