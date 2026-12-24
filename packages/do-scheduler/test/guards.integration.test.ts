/** Scopes "pause", "status", "recovery", "spend limit" and the paused and tripping run ends of "alarm upkeep". */
import { env, runDurableObjectAlarm } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { SpendLimitError, createScheduler } from '../src/index.js';
import { schedulerWithSteps } from '../src/scheduler.js';
import {
  clearFaults,
  clearRecords,
  failSwitch,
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
  until,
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

  it('a numeric var pauses, 0 included; null and false do not', async () => {
    for (const [value, paused] of [
      [1, true],
      [0, true],
      [null, false],
      [false, false],
    ] as const) {
      env.SCHEDULER_PAUSED = value as unknown as string;
      expect((await freshObject().status()).paused).toBe(paused);
    }
  });

  it('while paused, a scheduleTask() from outside a run sets no alarm', async () => {
    env.SCHEDULER_PAUSED = '1';
    const stub = freshObject();
    await stub.schedule('ok', { at: T0 + MINUTE });
    expect(await alarmOf(stub)).toBeNull();
  });

  it('while paused, scheduleTask() and cancelTask() do not read the alarm', async () => {
    env.SCHEDULER_PAUSED = '1';
    const stub = freshObject();
    await stub.touch();
    await inObject(stub, async (instance, state) => {
      const read = vi.spyOn(state.storage, 'getAlarm');
      await instance.scheduler.scheduleTask('ok', { ref: 'a', at: T0 + MINUTE });
      await instance.scheduler.cancelTask('ok', { ref: 'a' });
      expect(read).not.toHaveBeenCalled();
    });
  });

  for (const call of ['schedule', 'cancel'] as const) {
    it(`a trip landing during ${call}()'s alarm read arms nothing`, async () => {
      guardOptions.maxWakesPerHour = 1;
      capture('error');
      const stub = freshObject();
      await stub.schedule('ok', { ref: 'a', at: T0 + MINUTE });
      await stub.schedule('ok', { ref: 'b', at: T0 + 2 * MINUTE });
      const next = await evicted(stub);
      await inObject(next, async (instance, state) => {
        vi.spyOn(state.storage, 'getAlarm').mockImplementationOnce(async () => {
          await instance.scheduler.alarm();
          await instance.scheduler.alarm();
          return null;
        });
        await (call === 'schedule'
          ? instance.scheduler.scheduleTask('ok', { ref: 'c', at: T0 + 3 * MINUTE })
          : instance.scheduler.cancelTask('ok', { ref: 'a' }));
        expect(await state.storage.getAlarm()).toBeNull();
      });
    });
  }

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
        .scheduleTask('ok', { ref: 'blocked', at: T0 })
        .catch((error: unknown) => error),
    );
    expect(blocked).toBeInstanceOf(SpendLimitError);
    expect(await alarmOf(stub)).toBe(T0);
    clearFaults();
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    expect(journal.filter((entry) => entry.ref === 'held')).toHaveLength(1);
    expect(await alarmOf(stub)).toBe(T0 + MINUTE);
  });

  it('a task whose Worker call fails all 3 attempts during an injected block has failed_at and status() lists it', async () => {
    capture('error');
    capture('warn');
    const stub = freshObject();
    await stub.schedule('callsWorker', { ref: 'blocked', at: T0 });
    faults.workerCall = capError();
    for (const wait of [0, MINUTE, 2 * MINUTE]) {
      vi.setSystemTime(Date.now() + wait);
      await runDurableObjectAlarm(stub);
    }
    clearFaults();
    expect(journal.filter((entry) => entry.task === 'callsWorker')).toHaveLength(3);
    // Storage stays healthy in a Workers block, so the last failure still gives up, once.
    expect(journal.filter((entry) => entry.task === 'callsWorker:giveUp')).toHaveLength(1);
    const status = await stub.status();
    expect(status.failedTaskCount).toBe(1);
    expect(status.failedTasks).toEqual([
      { task: 'callsWorker', ref: 'blocked', failedAt: T0 + 3 * MINUTE },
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

  it('runs no table upgrade', async () => {
    const stub = freshObject();
    await stub.schedule('ok', { at: T0 + MINUTE });
    await inObject(stub, async (_instance, state) => {
      const step = vi.fn();
      const scheduler = schedulerWithSteps(
        state,
        { ok: { run: () => undefined } },
        { options: {}, steps: [step] },
      );
      await scheduler.status();
      expect(step).not.toHaveBeenCalled();
    });
  });

  it('lists the tasks being retried, soonest first, until a success, a give-up or a new schedule', async () => {
    failSwitch.on = true;
    capture('warn');
    capture('error');
    const stub = freshObject();
    await stub.schedule('switch', { ref: 'a', at: T0 });
    await stub.schedule('switch', { at: T0 + MINUTE });
    // Gives up on its one try at 00:01 and stays armed for the next day, so it is failed, not being retried.
    await stub.schedule('doomed', { ref: 'daily', cron: '1 0 * * *' });
    await stub.schedule('ok', { ref: 'waits', at: T0 + 60 * MINUTE });
    expect((await stub.status()).retryingTasks).toEqual([]);
    await runDurableObjectAlarm(stub);
    const once = { task: 'switch', ref: 'a', attempts: 1, dueAt: T0 + MINUTE };
    expect((await stub.status()).retryingTasks).toEqual([once]);
    vi.setSystemTime(T0 + MINUTE);
    await runDurableObjectAlarm(stub);
    const twice = { ...once, attempts: 2, dueAt: T0 + 3 * MINUTE };
    const objectWide = { task: 'switch', ref: undefined, attempts: 1, dueAt: T0 + 2 * MINUTE };
    expect((await stub.status()).retryingTasks).toEqual([objectWide, twice]);
    await stub.cancel('switch');
    await stub.schedule('switch', { ref: 'a', at: T0 + 3 * MINUTE });
    expect((await stub.status()).retryingTasks).toEqual([]);
    for (const at of [3, 4, 6]) {
      vi.setSystemTime(T0 + at * MINUTE);
      await runDurableObjectAlarm(stub);
    }
    const status = await stub.status();
    expect(status.retryingTasks).toEqual([]);
    expect(status.failedTasks).toMatchObject([
      { task: 'doomed', ref: 'daily' },
      { task: 'switch', ref: 'a' },
    ]);
  });

  it('on an object with no table reads empty and creates none', async () => {
    const status = await freshObject().status();
    expect(status).toEqual({
      nextAlarm: null,
      paused: false,
      trip: null,
      failedTaskCount: 0,
      failedTasks: [],
      retryingTasks: [],
    });
  });
});

describe('spend limit', () => {
  it('from SQL and from setAlarm() in scheduleTask() becomes a logged SpendLimitError', async () => {
    const errors = capture('error');
    const stub = freshObject();
    await stub.touch();
    for (const fault of ['sql', 'setAlarm'] as const) {
      faults[fault] = capError();
      const failure = await inObject(stub, (instance) =>
        instance.scheduler.scheduleTask('ok', { at: T0 + MINUTE }).catch((error: unknown) => error),
      );
      clearFaults();
      expect(failure).toBeInstanceOf(SpendLimitError);
      expect((failure as SpendLimitError).operation).toBe('schedule_task');
    }
    expect(errors.lines('scheduler_spend_limit')).toHaveLength(2);
  });

  for (const [call, fault] of [
    ['cancelTask', 'sql'],
    ['cancelTask', 'setAlarm'],
    ['status', 'sql'],
    ['status', 'getAlarm'],
    ['resetBreaker', 'kvDelete'],
    ['resetBreaker', 'setAlarm'],
  ] as const) {
    it(`from ${fault} in ${call}() becomes a logged SpendLimitError`, async () => {
      guardOptions.maxWakesPerHour = 1;
      const errors = capture('error');
      const stub = freshObject();
      if (call === 'resetBreaker') {
        await tripped(stub, 1);
      } else {
        await stub.schedule('ok', { ref: 'a', at: T0 + MINUTE });
        await stub.schedule('ok', { ref: 'b', at: T0 + 2 * MINUTE });
      }
      faults[fault] = capError();
      const failure = await inObject(stub, (instance) => {
        const calls = {
          cancelTask: () => instance.scheduler.cancelTask('ok', { ref: 'a' }),
          status: () => instance.scheduler.status(),
          resetBreaker: () => instance.scheduler.resetBreaker(),
        };
        return calls[call]().catch((error: unknown) => error);
      });
      clearFaults();
      const operation = {
        cancelTask: 'cancel_task',
        status: 'status',
        resetBreaker: 'reset_breaker',
      }[call];
      expect(failure).toBeInstanceOf(SpendLimitError);
      expect((failure as SpendLimitError).operation).toBe(operation);
      expect(
        errors.lines('scheduler_spend_limit').filter((line) => line.operation === operation),
      ).toHaveLength(1);
    });
  }

  for (const [name, error, event] of [
    ['the cap message', capError(), 'scheduler_spend_limit'],
    ['another error', new Error('disk'), 'scheduler_run_failed'],
  ] as const) {
    it(`on the trip key's write, ${name}: logged once, no throw, and no alarm`, async () => {
      guardOptions.maxWakesPerHour = 1;
      const errors = capture('error');
      const stub = freshObject();
      await stub.schedule('loop', { ref: 'l', at: T0 });
      await runDurableObjectAlarm(stub);
      faults.kvPut = error;
      await expect(runDurableObjectAlarm(stub)).resolves.toBe(true);
      clearFaults();
      expect(errors.lines(event).filter((line) => line.operation === 'breaker_trip')).toHaveLength(
        1,
      );
      expect(await alarmOf(stub)).toBeNull();
    });
  }

  it('another storage error is not typed as one', async () => {
    const stub = freshObject();
    faults.sql = new Error('disk');
    const failure = await inObject(stub, (instance) =>
      instance.scheduler.scheduleTask('ok', { at: T0 }).catch((error: unknown) => error),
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
    await blocked.schedule('ok', { ref: 'after-block', at: T0 + MINUTE });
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
    await until(() => records.setAlarm.length === 1);
    expect(records.setAlarm).toEqual(['run']);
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

describe('an unreadable trip', () => {
  const readFails = (): Error => new Error('kv read failed');

  /** Rows armed, then a new instance that cannot read the trip key. */
  async function unreadable(stub: Stub): Promise<Stub> {
    await stub.schedule('ok', { ref: 'due', at: T0 });
    await stub.schedule('ok', { ref: 'later', at: T0 + 10 * MINUTE });
    faults.kvGet = readFails();
    const next = await evicted(stub);
    clearRecords();
    return next;
  }

  it('a wake runs no task and keeps an alarm one minute out; when the read recovers the next wake runs', async () => {
    capture('error');
    const next = await unreadable(freshObject());
    await inObject(next, (instance) => instance.scheduler.alarm());
    expect(journal.filter((entry) => entry.ref === 'due')).toHaveLength(0);
    expect(await alarmOf(next)).toBe(T0 + MINUTE);
    clearFaults();
    vi.setSystemTime(T0 + MINUTE);
    await runDurableObjectAlarm(next);
    expect(journal.filter((entry) => entry.ref === 'due')).toHaveLength(1);
    expect(await alarmOf(next)).toBe(T0 + 10 * MINUTE);
  });

  it('a read that recovers to a real trip runs nothing and ends with no alarm', async () => {
    guardOptions.maxWakesPerHour = 1;
    capture('error');
    const stub = freshObject();
    await tripped(stub, 1);
    faults.kvGet = readFails();
    const next = await evicted(stub);
    await inObject(next, (instance) => instance.scheduler.alarm());
    expect(await alarmOf(next)).toBe(T0 + MINUTE);
    clearFaults();
    const ran = journal.length;
    vi.setSystemTime(T0 + MINUTE);
    await inObject(next, (instance) => instance.scheduler.alarm());
    expect(journal.length).toBe(ran);
    expect(await alarmOf(next)).toBeNull();
    expect(await tripKey(next)).toBeDefined();
  });

  describe('when the read changes during the re-arm of a start', () => {
    /** Runs the start's re-arm with the trip read failing up to `getAlarm()`, then `after()` during it. */
    async function rearmWith(next: Stub, after: () => void): Promise<number | null> {
      return inObject(next, async (instance, state) => {
        expect(instance.scheduler.rearmPending).toBe(true);
        const real = state.storage.getAlarm.bind(state.storage);
        const read = vi.spyOn(state.storage, 'getAlarm').mockImplementationOnce(async () => {
          after();
          return real();
        });
        await instance.scheduler.rearmIfPending();
        read.mockRestore();
        return state.storage.getAlarm();
      });
    }

    async function noAlarmUnreadable(stub: Stub): Promise<Stub> {
      await inObject(stub, (_instance, state) => state.storage.deleteAlarm());
      faults.kvGet = readFails();
      return evicted(stub);
    }

    it('a read that recovers with no trip arms the earliest due_at', async () => {
      capture('error');
      const stub = freshObject();
      await stub.schedule('ok', { ref: 'a', at: T0 + 10 * MINUTE });
      const next = await noAlarmUnreadable(stub);
      expect(await rearmWith(next, clearFaults)).toBe(T0 + 10 * MINUTE);
    });

    it('a read that recovers to a real trip sets no alarm', async () => {
      guardOptions.maxWakesPerHour = 1;
      capture('error');
      const stub = freshObject();
      await tripped(stub, 1);
      await stub.schedule('ok', { ref: 'a', at: T0 + 10 * MINUTE });
      const next = await noAlarmUnreadable(stub);
      expect(await rearmWith(next, clearFaults)).toBeNull();
    });

    it('a run that loses the table during the read keeps the alarm it set', async () => {
      capture('error');
      capture('warn');
      const stub = freshObject();
      await stub.schedule('ok', { ref: 'due', at: T0 });
      await stub.schedule('ok', { ref: 'later', at: T0 + 10 * MINUTE });
      const next = await noAlarmUnreadable(stub);
      const alarm = await inObject(next, async (instance, state) => {
        expect(instance.scheduler.rearmPending).toBe(true);
        const real = state.storage.getAlarm.bind(state.storage);
        let run: Promise<void> | undefined;
        const read = vi.spyOn(state.storage, 'getAlarm').mockImplementationOnce(async () => {
          clearFaults();
          faults.sql = new Error('sql down');
          run = instance.scheduler.alarm();
          return real();
        });
        await instance.scheduler.rearmIfPending();
        await run;
        read.mockRestore();
        clearFaults();
        return state.storage.getAlarm();
      });
      expect(alarm).toBe(T0 + MINUTE);
    });

    it('a read that recovers with no armed row left deletes the alarm', async () => {
      capture('error');
      const stub = freshObject();
      await stub.schedule('ok', { ref: 'a', at: T0 + 10 * MINUTE });
      const next = await noAlarmUnreadable(stub);
      const alarm = await inObject(next, async (instance, state) => {
        expect(instance.scheduler.rearmPending).toBe(true);
        const real = state.storage.getAlarm.bind(state.storage);
        const read = vi.spyOn(state.storage, 'getAlarm').mockImplementationOnce(async () => {
          clearFaults();
          state.storage.sql.exec('DELETE FROM __scheduled_task');
          await state.storage.setAlarm(T0 + 5 * MINUTE);
          return real();
        });
        await instance.scheduler.rearmIfPending();
        read.mockRestore();
        return state.storage.getAlarm();
      });
      expect(alarm).toBeNull();
    });

    it('a read that keeps failing holds the alarm one minute out', async () => {
      capture('error');
      const stub = freshObject();
      await stub.schedule('ok', { ref: 'a', at: T0 + 10 * MINUTE });
      const next = await noAlarmUnreadable(stub);
      expect(await rearmWith(next, () => undefined)).toBe(T0 + MINUTE);
    });
  });

  it('a wake with no armed row ends with no alarm', async () => {
    capture('error');
    const stub = freshObject();
    await stub.schedule('ok', { ref: 'a', at: T0 });
    await stub.cancel('ok', { ref: 'a' });
    faults.kvGet = readFails();
    const next = await evicted(stub);
    await inObject(next, async (instance, state) => {
      await state.storage.setAlarm(T0 + MINUTE);
      await instance.scheduler.alarm();
    });
    expect(await alarmOf(next)).toBeNull();
  });

  it('a wake whose read of the rows also fails keeps an alarm one minute out, with no row armed', async () => {
    capture('error');
    const stub = freshObject();
    await stub.schedule('ok', { ref: 'a', at: T0 + 10 * MINUTE });
    await stub.cancel('ok', { ref: 'a' });
    faults.kvGet = readFails();
    const next = await evicted(stub);
    await inObject(next, async (instance) => {
      faults.sql = new Error('sql down');
      await instance.scheduler.alarm();
      delete faults.sql;
    });
    expect(await alarmOf(next)).toBe(T0 + MINUTE);
  });

  it('a pause wins: a wake, a scheduleTask() and a reset leave no alarm', async () => {
    capture('error');
    const stub = freshObject();
    await stub.schedule('ok', { ref: 'a', at: T0 + MINUTE });
    faults.kvGet = readFails();
    env.SCHEDULER_PAUSED = '1';
    const next = await evicted(stub);
    await inObject(next, async (instance, state) => {
      await state.storage.setAlarm(T0 + MINUTE);
      await instance.scheduler.alarm();
    });
    expect(await alarmOf(next)).toBeNull();
    await next.schedule('ok', { ref: 'b', at: T0 + MINUTE });
    await next.resetBreaker();
    expect(await alarmOf(next)).toBeNull();
  });

  it('a paused wake whose trip cannot be read runs no due task', async () => {
    capture('error');
    const stub = freshObject();
    await stub.schedule('ok', { ref: 'due', at: T0 });
    faults.kvGet = readFails();
    env.SCHEDULER_PAUSED = '1';
    const next = await evicted(stub);
    await inObject(next, (instance) => instance.scheduler.alarm());
    expect(journal.filter((entry) => entry.ref === 'due')).toHaveLength(0);
    expect(await alarmOf(next)).toBeNull();
  });

  it("the start's re-arm sets the retry, not the earliest due_at, and a second call writes nothing", async () => {
    capture('error');
    const stub = freshObject();
    await stub.schedule('ok', { ref: 'a', at: T0 + 10 * MINUTE });
    await inObject(stub, (_instance, state) => state.storage.deleteAlarm());
    faults.kvGet = readFails();
    const next = await evicted(stub);
    clearRecords();
    await next.touch();
    await next.touch();
    expect(records.setAlarm).toEqual(['rearm']);
    expect(await alarmOf(next)).toBe(T0 + MINUTE);
  });

  for (const call of ['schedule', 'cancel'] as const) {
    it(`${call}() with no alarm set arms the retry, and again writes nothing`, async () => {
      capture('error');
      const next = await unreadable(freshObject());
      await next.touch();
      await inObject(next, (_instance, state) => state.storage.deleteAlarm());
      const fresh = await evicted(next);
      await inObject(fresh, (_instance, state) => state.storage.deleteAlarm());
      clearRecords();
      const act = (ref: string) =>
        call === 'schedule'
          ? fresh.schedule('ok', { ref, at: T0 + 20 * MINUTE })
          : fresh.cancel('ok', { ref });
      await act('x');
      await act('y');
      expect(await alarmOf(fresh)).toBe(T0 + MINUTE);
      expect(records.setAlarm).toHaveLength(1);
    });
  }

  it('a cancelTask() of the last armed row arms no retry', async () => {
    capture('error');
    const stub = freshObject();
    await stub.schedule('ok', { ref: 'a', at: T0 + MINUTE });
    await inObject(stub, (_instance, state) => state.storage.deleteAlarm());
    faults.kvGet = readFails();
    const next = await evicted(stub);
    await inObject(next, async (instance, state) => {
      await instance.scheduler.cancelTask('ok', { ref: 'a' });
      expect(await state.storage.getAlarm()).toBeNull();
    });
  });

  it('a scheduleTask() pulls a later alarm in to the retry and leaves an earlier one', async () => {
    capture('error');
    const next = await unreadable(freshObject());
    // With no row before the alarm, the start marks nothing and this call alone moves it.
    await next.cancel('ok', { ref: 'due' });
    await inObject(next, (_instance, state) => state.storage.setAlarm(T0 + 10 * MINUTE));
    const later = await evicted(next);
    await later.schedule('ok', { ref: 'x', at: T0 + 20 * MINUTE });
    expect(await alarmOf(later)).toBe(T0 + MINUTE);
    vi.setSystemTime(T0 + 30_000);
    clearRecords();
    await later.schedule('ok', { ref: 'y', at: T0 + 20 * MINUTE });
    expect(records.setAlarm).toEqual([]);
    expect(await alarmOf(later)).toBe(T0 + MINUTE);
  });

  it('a cancelTask() pulls a later alarm in to the retry', async () => {
    capture('error');
    const next = await unreadable(freshObject());
    // With no row before the alarm, the start marks nothing and this call alone moves it.
    await next.cancel('ok', { ref: 'due' });
    await inObject(next, (_instance, state) => state.storage.setAlarm(T0 + 10 * MINUTE));
    const later = await evicted(next);
    await later.cancel('ok', { ref: 'missing' });
    expect(await alarmOf(later)).toBe(T0 + MINUTE);
  });

  it("the start's re-arm pulls a later alarm in to the retry", async () => {
    capture('error');
    const stub = freshObject();
    await stub.schedule('ok', { ref: 'a', at: T0 + 5 * MINUTE });
    await inObject(stub, (_instance, state) => state.storage.setAlarm(T0 + 10 * MINUTE));
    faults.kvGet = readFails();
    const next = await evicted(stub);
    clearRecords();
    await next.touch();
    expect(records.setAlarm).toEqual(['rearm']);
    expect(await alarmOf(next)).toBe(T0 + MINUTE);
  });

  it('resetBreaker() needs no read: it deletes the key and re-arms to the earliest due_at', async () => {
    guardOptions.maxWakesPerHour = 1;
    capture('error');
    const stub = freshObject();
    await tripped(stub, 1);
    faults.kvGet = readFails();
    const next = await evicted(stub);
    await next.resetBreaker();
    clearFaults();
    expect(await tripKey(next)).toBeUndefined();
    expect(await alarmOf(next)).toBe(T0);
  });

  it('status() keeps rejecting: it cannot report no trip for a key it could not read', async () => {
    capture('error');
    const next = await unreadable(freshObject());
    await expect(
      inObject(next, (instance) =>
        instance.scheduler.status().catch((error: unknown) => (error as Error).message),
      ),
    ).resolves.toBe('kv read failed');
  });
});

describe('options', () => {
  for (const className of ['', 7, null]) {
    it(`refuses the className ${JSON.stringify(className)}`, async () => {
      await inObject(freshObject(), (_instance, state) => {
        expect(() => createScheduler(state, {}, { className: className as string })).toThrow(
          /`className` must be non-empty text/,
        );
      });
    });
  }
});
