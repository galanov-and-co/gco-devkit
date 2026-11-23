/** Scopes "pause", "status", "recovery", "spend limit" and the paused and tripping run ends of "alarm upkeep". */
import { env, runDurableObjectAlarm } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { SpendLimitError } from '../src/index.js';
import {
  clearFaults,
  clearRecords,
  faults,
  guardOptions,
  journal,
  records,
} from './fixture/worker.ts';
import {
  TRIP_KEY,
  alarmOf,
  capError,
  capture,
  evicted,
  holdBindings,
  resetGuards,
  tripKey,
  tripped,
  versionOf,
} from './guard-helpers.ts';
import { MINUTE, T0, freshObject, inObject, rows, startClock, stopClock } from './helpers.ts';
import type { Stub } from './helpers.ts';

const DAY = 24 * 60 * MINUTE;
let restoreBindings: () => void;

beforeEach(() => {
  startClock();
  resetGuards();
  restoreBindings = holdBindings();
});
afterEach(() => {
  restoreBindings();
  resetGuards();
  stopClock();
  vi.restoreAllMocks();
});

/** Rows armed, the alarm deleted and the object evicted. */
async function unset(stub: Stub): Promise<Stub> {
  await stub.schedule('ok', { ref: 'a', at: T0 + MINUTE });
  await stub.schedule('ok', { ref: 'b', at: T0 + 2 * MINUTE });
  await inObject(stub, (_instance, state) => state.storage.deleteAlarm());
  const next = await evicted(stub);
  clearRecords();
  return next;
}

describe('alarm upkeep: the guarded run ends', () => {
  it('a paused run runs its due tasks and ends with no alarm, one a handler set included', async () => {
    const stub = freshObject();
    await stub.schedule('arm', { ref: 'r', at: T0 });
    env.SCHEDULER_PAUSED = '1';
    const next = await evicted(stub);
    await inObject(next, async (instance, state) => {
      await state.storage.setAlarm(T0 + MINUTE);
      await instance.scheduler.alarm();
      expect(await state.storage.getAlarm()).toBeNull();
    });
    expect(journal.map((entry) => entry.task)).toContain('arm');
  });

  it('a tripping run ends with no alarm, one a handler set included', async () => {
    guardOptions.maxWakesPerHour = 1;
    capture('error');
    const stub = freshObject();
    await inObject(stub, (instance) => instance.scheduler.alarm());
    await stub.schedule('ok', { ref: 'later', at: T0 + MINUTE });
    await inObject(stub, async (instance, state) => {
      await state.storage.setAlarm(T0 + 2 * MINUTE);
      await instance.scheduler.alarm();
      expect(await state.storage.getAlarm()).toBeNull();
    });
    expect(await tripKey(stub)).toBeDefined();
  });
});

describe('pause', () => {
  it('any non-empty text pauses, and an empty var does not', async () => {
    for (const [value, paused] of [
      ['1', true],
      ['0', true],
      ['false', true],
      ['', false],
    ] as const) {
      env.SCHEDULER_PAUSED = value;
      expect((await freshObject().status()).paused).toBe(paused);
    }
  });

  it('while paused, a schedule() from outside a run sets no alarm', async () => {
    env.SCHEDULER_PAUSED = '1';
    const stub = freshObject();
    await stub.schedule('ok', { at: T0 + MINUTE });
    expect(await alarmOf(stub)).toBeNull();
  });

  it('while paused with armed rows, a start, its first call, schedule, cancel and status set no alarm', async () => {
    const stub = freshObject();
    await stub.schedule('ok', { ref: 'a', at: T0 + MINUTE });
    await inObject(stub, (_instance, state) => state.storage.deleteAlarm());
    env.SCHEDULER_PAUSED = '1';
    const next = await evicted(stub);
    clearRecords();
    await next.touch();
    await next.schedule('ok', { ref: 'b', at: T0 + MINUTE });
    await next.cancel('ok', { ref: 'b' });
    await next.status();
    expect(records.setAlarm).toEqual([]);
    expect(await alarmOf(next)).toBeNull();
  });
});

describe('recovery', () => {
  it('after the pause clears, the next start marks the re-arm and its first call performs it', async () => {
    env.SCHEDULER_PAUSED = '1';
    const stub = freshObject();
    await stub.schedule('ok', { at: T0 + MINUTE });
    delete env.SCHEDULER_PAUSED;
    const next = await evicted(stub);
    await next.touch();
    expect(await alarmOf(next)).toBe(T0 + MINUTE);
  });

  it('after a deleted alarm, as a spend-limit block leaves it, the next start marks and its first call re-arms', async () => {
    const next = await unset(freshObject());
    await next.touch();
    expect(records.setAlarm).toEqual(['rearm']);
    expect(await alarmOf(next)).toBe(T0 + MINUTE);
  });

  it('a held alarm fires once after the block lifts, and the run ends with the invariant intact', async () => {
    capture('error');
    const stub = freshObject();
    await stub.schedule('ok', { ref: 'held', at: T0 });
    await stub.schedule('ok', { ref: 'next', at: T0 + MINUTE });
    faults.sql = capError();
    faults.setAlarm = capError();
    const blocked = await inObject(stub, (instance) =>
      instance.scheduler
        .schedule('ok', { ref: 'blocked', at: T0 })
        .catch((error: unknown) => error),
    );
    expect(blocked).toBeInstanceOf(SpendLimitError);
    expect(await alarmOf(stub)).toBe(T0);
    clearFaults();
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    expect(journal.filter((entry) => entry.ref === 'held')).toHaveLength(1);
    expect(await alarmOf(stub)).toBe(T0 + MINUTE);
  });

  it('a task failing all 3 attempts during a block has failed_at and status() lists it', async () => {
    capture('error');
    capture('warn');
    const stub = freshObject();
    await stub.schedule('fail', { ref: 'blocked', at: T0 });
    for (const wait of [0, MINUTE, 2 * MINUTE]) {
      vi.setSystemTime(Date.now() + wait);
      await runDurableObjectAlarm(stub);
    }
    const status = await stub.status();
    expect(status.failedTaskCount).toBe(1);
    expect(status.failedTasks).toEqual([
      { task: 'fail', ref: 'blocked', failedAt: T0 + 3 * MINUTE },
    ]);
  });
});

describe('status', () => {
  for (const isTripped of [false, true]) {
    it(`writes nothing and never runs the daily step (${isTripped ? 'tripped' : 'not tripped'})`, async () => {
      capture('warn');
      env.CF_VERSION_METADATA = versionOf('v1');
      const stub = freshObject();
      await stub.schedule('ok', { ref: 'armed', at: T0 + DAY });
      await inObject(stub, (_instance, state) => {
        state.storage.sql.exec(
          `INSERT INTO __scheduled_task (task, ref, due_at, attempts, failed_at, created_at, updated_at)
           VALUES ('fail', 'old', NULL, 3, ?, ?, ?)`,
          T0 - 40 * DAY,
          T0 - 40 * DAY,
          T0 - 40 * DAY,
        );
        state.storage.kv.put('__scheduled_task.failed_checked_at', T0 - 2 * DAY);
        if (isTripped) {
          state.storage.kv.put(TRIP_KEY, { at: T0, version: versionOf('v1') });
        }
      });
      const next = await evicted(stub);
      await next.touch();
      await inObject(next, async (instance, state) => {
        await state.storage.deleteAlarm();
        const snapshot = () => ({
          rows: rows(state),
          kv: [...state.storage.kv.list()],
        });
        const before = snapshot();
        const status = await instance.scheduler.status();
        expect(snapshot()).toEqual(before);
        expect(await state.storage.getAlarm()).toBeNull();
        expect(status.nextAlarm).toBeNull();
        expect(status.failedTaskCount).toBe(1);
        expect(status.trip !== null).toBe(isTripped);
      });
    });
  }

  it('on an object with no table reads empty and creates none', async () => {
    const status = await freshObject().status();
    expect(status).toEqual({
      nextAlarm: null,
      paused: false,
      trip: null,
      failedTaskCount: 0,
      failedTasks: [],
    });
  });
});

describe('spend limit', () => {
  it('from SQL and from setAlarm() in schedule() becomes a logged SpendLimitError', async () => {
    const errors = capture('error');
    const stub = freshObject();
    await stub.touch();
    for (const fault of ['sql', 'setAlarm'] as const) {
      faults[fault] = capError();
      const failure = await inObject(stub, (instance) =>
        instance.scheduler.schedule('ok', { at: T0 + MINUTE }).catch((error: unknown) => error),
      );
      clearFaults();
      expect(failure).toBeInstanceOf(SpendLimitError);
      expect((failure as SpendLimitError).operation).toBe('schedule');
    }
    expect(errors.lines('scheduler_spend_limit')).toHaveLength(2);
  });

  it('another storage error is not typed as one', async () => {
    const stub = freshObject();
    faults.sql = new Error('disk');
    const failure = await inObject(stub, (instance) =>
      instance.scheduler.schedule('ok', { at: T0 }).catch((error: unknown) => error),
    );
    clearFaults();
    expect(failure).not.toBeInstanceOf(SpendLimitError);
  });

  for (const fault of ['getAlarm', 'sql'] as const) {
    it(`on the start's ${fault}: logged, no throw, and the object answers`, async () => {
      const errors = capture('error');
      const next = await unset(freshObject());
      faults[fault] = capError();
      await next.touch();
      clearFaults();
      expect(errors.lines('scheduler_spend_limit').map((line) => line.operation)).toEqual([
        'start',
      ]);
      expect(records.setAlarm).toEqual([]);
    });
  }

  it("on the trip key's delete: logged, the trip stays, and the next start under that id clears and marks", async () => {
    guardOptions.maxWakesPerHour = 1;
    const errors = capture('error');
    env.CF_VERSION_METADATA = versionOf('v1');
    const stub = freshObject();
    await tripped(stub, 1);
    env.CF_VERSION_METADATA = versionOf('v2');
    faults.kvDelete = capError();
    const blocked = await evicted(stub);
    await blocked.touch();
    clearFaults();
    expect(errors.lines('scheduler_spend_limit').map((line) => line.operation)).toEqual(['start']);
    expect(await tripKey(blocked)).toBeDefined();
    expect(await alarmOf(blocked)).toBeNull();
    clearRecords();
    const next = await evicted(blocked);
    await next.touch();
    expect(await tripKey(next)).toBeUndefined();
    expect(records.starts).toEqual([{ marked: true, pending: true }]);
    expect(records.setAlarm).toEqual(['rearm']);
  });

  it("on the re-arm's setAlarm(): logged, the call runs, the next attempts none, and the next start re-arms", async () => {
    const errors = capture('error');
    const next = await unset(freshObject());
    faults.setAlarm = capError();
    await next.touch();
    await next.touch();
    clearFaults();
    expect(records.setAlarm).toEqual(['rearm']);
    expect(errors.lines('scheduler_spend_limit').map((line) => line.operation)).toEqual(['rearm']);
    clearRecords();
    const again = await evicted(next);
    await again.touch();
    expect(records.setAlarm).toEqual(['rearm']);
    expect(await alarmOf(again)).toBe(T0 + MINUTE);
  });

  it("a cleared trip's re-arm under the cap: the next start, the injection stopped, performs it", async () => {
    guardOptions.maxWakesPerHour = 1;
    capture('error');
    env.CF_VERSION_METADATA = versionOf('v1');
    const stub = freshObject();
    await tripped(stub, 1);
    env.CF_VERSION_METADATA = versionOf('v2');
    const cleared = await evicted(stub);
    faults.setAlarm = capError();
    await cleared.touch();
    clearFaults();
    expect(await tripKey(cleared)).toBeUndefined();
    expect(await alarmOf(cleared)).toBeNull();
    const next = await evicted(cleared);
    await next.touch();
    expect(await alarmOf(next)).not.toBeNull();
  });

  it('the mark is cleared before the first await: a second re-arm in the call and in a concurrent call find none', async () => {
    capture('error');
    const next = await unset(freshObject());
    faults.setAlarm = capError();
    faults.setAlarmHeld = true;
    const first = next.rearmTwice();
    await vi.waitFor(() => expect(records.setAlarm).toEqual(['run']));
    const concurrent = await next.rearmOnce();
    expect(records.order).not.toContain('setAlarm-rejected');
    faults.setAlarmHeld = false;
    const [outer, inner] = await first;
    clearFaults();
    expect([outer, inner, concurrent]).toEqual([true, false, false]);
    expect(records.setAlarm).toEqual(['run']);
    expect(records.order.indexOf('rearmOnce-entered')).toBeLessThan(
      records.order.indexOf('setAlarm-rejected'),
    );
    expect(records.order.indexOf('rearmOnce-entered')).toBeGreaterThan(-1);
  });

  it('a run whose final setAlarm() throws logs it, marks nothing and ends unset; the next start re-arms', async () => {
    const errors = capture('error');
    const stub = freshObject();
    await stub.schedule('ok', { ref: 'now', at: T0 });
    await stub.schedule('ok', { ref: 'later', at: T0 + MINUTE });
    faults.setAlarm = capError();
    await runDurableObjectAlarm(stub);
    clearFaults();
    expect(errors.lines('scheduler_spend_limit').map((line) => line.operation)).toEqual([
      'run_end',
    ]);
    expect(await inObject(stub, (instance) => instance.scheduler.rearmPending)).toBe(false);
    expect(await alarmOf(stub)).toBeNull();
    const next = await evicted(stub);
    await next.touch();
    expect(await alarmOf(next)).toBe(T0 + MINUTE);
  });
});
