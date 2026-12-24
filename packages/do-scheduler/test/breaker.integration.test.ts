/**
 * Scopes "breaker", "breaker shapes", "breaker version" and "breaker loops". A wake is `runDurableObjectAlarm`, which
 * runs `alarm()` inside a fetch; eviction is forced, and the next call starts a fresh instance.
 */
import { env, runDurableObjectAlarm } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { SpendLimitError } from '../src/index.js';
import {
  clearFaults,
  clearRecords,
  faults,
  gate,
  guardOptions,
  journal,
  records,
} from './fixture/worker.ts';
import type { JournalEntry } from './fixture/worker.ts';
import {
  alarmOf,
  capError,
  capture,
  evicted,
  holdBindings,
  resetGuards,
  TRIP_KEY,
  tripKey,
  tripped,
  until,
  versionOf,
} from './guard-helpers.ts';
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

const HOUR = 60 * MINUTE;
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

describe('breaker', () => {
  it('a loop past N trips, logs one event, writes one key, throws nothing and leaves no alarm', async () => {
    guardOptions.maxWakesPerHour = 3;
    env.CF_VERSION_METADATA = versionOf('v1');
    const errors = capture('error');
    const stub = freshObject();
    await stub.schedule('loop', { ref: 'l', at: T0 });
    for (let wake = 0; wake < 4; wake++) {
      expect(await runDurableObjectAlarm(stub)).toBe(true);
    }
    expect(await runDurableObjectAlarm(stub)).toBe(false);
    expect(await alarmOf(stub)).toBeNull();
    expect(await tripKey(stub)).toEqual({ at: T0, version: versionOf('v1') });
    const events = errors.lines('scheduler_breaker_tripped');
    expect(events).toEqual([
      {
        event: 'scheduler_breaker_tripped',
        level: 'error',
        class: 'ScheduledObject',
        objectId: stub.id.toString(),
        wakesInHour: 4,
      },
    ]);
  });

  it('the trip survives eviction, and a tripped wake runs no task', async () => {
    guardOptions.maxWakesPerHour = 1;
    const stub = freshObject();
    await tripped(stub, 1);
    const next = await evicted(stub);
    expect((await next.status()).trip).not.toBeNull();
    const ran = journal.length;
    await inObject(next, (instance) => instance.scheduler.alarm());
    expect(journal.length).toBe(ran);
    expect(await alarmOf(next)).toBeNull();
  });

  it('wakes older than an hour leave the count', async () => {
    guardOptions.maxWakesPerHour = 2;
    const stub = freshObject();
    await inObject(stub, async (instance) => {
      await instance.scheduler.alarm();
      await instance.scheduler.alarm();
      vi.setSystemTime(T0 + HOUR);
      await instance.scheduler.alarm();
      await instance.scheduler.alarm();
    });
    expect(await tripKey(stub)).toBeUndefined();
  });

  it('wakes inside the hour stay in the count', async () => {
    guardOptions.maxWakesPerHour = 2;
    capture('error');
    const stub = freshObject();
    await inObject(stub, async (instance) => {
      await instance.scheduler.alarm();
      await instance.scheduler.alarm();
      vi.setSystemTime(T0 + 59 * MINUTE);
      await instance.scheduler.alarm();
    });
    expect(await tripKey(stub)).toBeDefined();
  });

  it('the manual reset clears, re-arms, and a loop still broken trips again with one more event', async () => {
    guardOptions.maxWakesPerHour = 2;
    const errors = capture('error');
    const stub = freshObject();
    await tripped(stub, 2);
    expect(errors.lines('scheduler_breaker_tripped')).toHaveLength(1);
    await stub.resetBreaker();
    expect(await tripKey(stub)).toBeUndefined();
    expect(await alarmOf(stub)).toBe(T0);
    // The reset emptied the count: the limit's two wakes pass, and the third trips.
    for (let wake = 0; wake < 2; wake++) {
      await runDurableObjectAlarm(stub);
      expect(await tripKey(stub)).toBeUndefined();
    }
    expect(errors.lines('scheduler_breaker_tripped')).toHaveLength(1);
    await runDurableObjectAlarm(stub);
    expect(await tripKey(stub)).toBeDefined();
    expect(await alarmOf(stub)).toBeNull();
    expect(errors.lines('scheduler_breaker_tripped')).toHaveLength(2);
  });

  it('the manual reset on an object not tripped writes nothing', async () => {
    const stub = freshObject();
    await stub.schedule('ok', { at: T0 + MINUTE });
    await inObject(stub, async (instance, state) => {
      const put = vi.spyOn(state.storage.kv, 'put');
      const remove = vi.spyOn(state.storage.kv, 'delete');
      const set = vi.spyOn(state.storage, 'setAlarm');
      await instance.scheduler.resetBreaker();
      expect(put).not.toHaveBeenCalled();
      expect(remove).not.toHaveBeenCalled();
      expect(set).not.toHaveBeenCalled();
    });
  });

  it('a wake on a tripped instance neither records the trip again nor logs another event', async () => {
    guardOptions.maxWakesPerHour = 1;
    const errors = capture('error');
    const stub = freshObject();
    await tripped(stub, 1);
    const recorded = await tripKey(stub);
    vi.setSystemTime(T0 + MINUTE);
    await inObject(stub, (instance) => instance.scheduler.alarm());
    expect(await tripKey(stub)).toEqual(recorded);
    expect(errors.lines('scheduler_breaker_tripped')).toHaveLength(1);
  });

  it('the manual reset while paused clears the trip and sets no alarm', async () => {
    guardOptions.maxWakesPerHour = 1;
    capture('error');
    const stub = freshObject();
    await tripped(stub, 1);
    env.SCHEDULER_PAUSED = '1';
    const next = await evicted(stub);
    await next.resetBreaker();
    expect(await tripKey(next)).toBeUndefined();
    expect(await alarmOf(next)).toBeNull();
  });

  it('a reset whose re-arm failed is retried by the next reset, which then writes nothing more', async () => {
    guardOptions.maxWakesPerHour = 1;
    capture('error');
    const stub = freshObject();
    await tripped(stub, 1);
    faults.setAlarm = capError();
    const failure = await inObject(stub, (instance) =>
      instance.scheduler.resetBreaker().catch((error: unknown) => error),
    );
    expect(failure).toBeInstanceOf(SpendLimitError);
    expect(await tripKey(stub)).toBeUndefined();
    expect(await alarmOf(stub)).toBeNull();
    const again = await inObject(stub, (instance) =>
      instance.scheduler.resetBreaker().catch((error: unknown) => error),
    );
    expect(again).toBeInstanceOf(SpendLimitError);
    clearFaults();
    await stub.resetBreaker();
    expect(await alarmOf(stub)).toBe(T0);
    // The row moves later and the alarm stays: a reset that still held the failure would set it to the new time.
    await stub.schedule('loop', { ref: 'l', at: T0 + 10 * MINUTE });
    clearRecords();
    await stub.resetBreaker();
    expect(records.setAlarm).toEqual([]);
  });

  it('two resets in one turn whose re-arm fails leave the retry to the next reset', async () => {
    guardOptions.maxWakesPerHour = 1;
    capture('error');
    const stub = freshObject();
    await tripped(stub, 1);
    faults.setAlarm = capError();
    await inObject(stub, async (instance) => {
      await Promise.allSettled([
        instance.scheduler.resetBreaker(),
        instance.scheduler.resetBreaker(),
      ]);
    });
    expect(await alarmOf(stub)).toBeNull();
    clearFaults();
    await stub.resetBreaker();
    expect(await alarmOf(stub)).toBe(T0);
  });

  it('a reset on a tripped object with no armed row clears the trip and sets no alarm', async () => {
    guardOptions.maxWakesPerHour = 1;
    capture('error');
    const stub = freshObject();
    await tripped(stub, 1);
    await stub.cancel('loop', { ref: 'l' });
    const next = await evicted(stub);
    clearRecords();
    await next.resetBreaker();
    expect(await tripKey(next)).toBeUndefined();
    expect(records.setAlarm).toEqual([]);
    expect(await alarmOf(next)).toBeNull();
  });

  it('a reset during the tripping run leaves the alarm to the run end', async () => {
    guardOptions.maxWakesPerHour = 1;
    capture('error');
    const stub = freshObject();
    await stub.schedule('ok', { ref: 'first', at: T0 });
    await runDurableObjectAlarm(stub);
    await stub.schedule('slow', { ref: 'r', at: T0 });
    await stub.schedule('ok', { ref: 'next', at: T0 + MINUTE });
    const run = runDurableObjectAlarm(stub);
    await until(() => journal.at(-1)?.task === 'slow');
    expect(await tripKey(stub)).toBeDefined();
    clearRecords();
    await stub.resetBreaker();
    expect(records.setAlarm).toEqual([]);
    gate.open = true;
    await run;
    expect(records.setAlarm).toHaveLength(1);
    expect(await alarmOf(stub)).toBe(T0 + MINUTE);
  });

  it('two resets retrying a failed re-arm keep the retry, and a pair that succeeds writes once', async () => {
    guardOptions.maxWakesPerHour = 1;
    capture('error');
    const stub = freshObject();
    await tripped(stub, 1);
    faults.setAlarm = capError();
    const both = (): Promise<unknown> =>
      inObject(stub, (instance) =>
        Promise.allSettled([instance.scheduler.resetBreaker(), instance.scheduler.resetBreaker()]),
      );
    await both();
    await both();
    expect(await alarmOf(stub)).toBeNull();
    clearFaults();
    clearRecords();
    await both();
    expect(records.setAlarm).toHaveLength(1);
    expect(await alarmOf(stub)).toBe(T0);
  });

  it('a reset during the tripping run whose end write fails leaves the re-arm to the next reset', async () => {
    guardOptions.maxWakesPerHour = 1;
    capture('error');
    const stub = freshObject();
    await stub.schedule('ok', { ref: 'first', at: T0 });
    await runDurableObjectAlarm(stub);
    await stub.schedule('slow', { ref: 'r', at: T0 });
    await stub.schedule('ok', { ref: 'next', at: T0 + MINUTE });
    const run = runDurableObjectAlarm(stub);
    await until(() => journal.at(-1)?.task === 'slow');
    await stub.resetBreaker();
    faults.setAlarm = capError();
    gate.open = true;
    await run;
    clearFaults();
    expect(await alarmOf(stub)).toBeNull();
    clearRecords();
    await stub.resetBreaker();
    expect(records.setAlarm).toHaveLength(1);
    expect(await alarmOf(stub)).toBe(T0 + MINUTE);
    clearRecords();
    await stub.resetBreaker();
    expect(records.setAlarm).toEqual([]);
  });

  it('a reset on an object not tripped repairs a failed alarm write, and rejects while the block holds', async () => {
    capture('error');
    const stub = freshObject();
    await stub.schedule('ok', { ref: 'far', at: T0 + 60 * MINUTE });
    faults.setAlarm = capError();
    await inObject(stub, async (instance, state) => {
      const remove = vi.spyOn(state.storage.kv, 'delete');
      await expect(
        instance.scheduler.scheduleTask('ok', { ref: 'near', at: T0 + 10 * MINUTE }),
      ).rejects.toThrow(SpendLimitError);
      await expect(instance.scheduler.resetBreaker()).rejects.toThrow(SpendLimitError);
      clearFaults();
      await instance.scheduler.resetBreaker();
      expect(remove).not.toHaveBeenCalled();
    });
    expect(await alarmOf(stub)).toBe(T0 + 10 * MINUTE);
  });

  it('a reset whose read of the armed rows keeps failing is retried by each next reset', async () => {
    guardOptions.maxWakesPerHour = 1;
    capture('error');
    const stub = freshObject();
    await tripped(stub, 1);
    await inObject(stub, async (instance) => {
      faults.sql = capError();
      await expect(instance.scheduler.resetBreaker()).rejects.toThrow(SpendLimitError);
      await expect(instance.scheduler.resetBreaker()).rejects.toThrow(SpendLimitError);
      clearFaults();
      await instance.scheduler.resetBreaker();
    });
    expect(await alarmOf(stub)).toBe(T0);
  });

  it('a reset overlapping another that is re-arming does not read the armed rows again', async () => {
    guardOptions.maxWakesPerHour = 1;
    capture('error');
    const stub = freshObject();
    await tripped(stub, 1);
    await inObject(stub, async (instance, state) => {
      const sql = spyOnSql(state);
      await Promise.all([instance.scheduler.resetBreaker(), instance.scheduler.resetBreaker()]);
      expect(
        sql.statements().filter((text) => text.includes('ORDER BY due_at LIMIT 1')),
      ).toHaveLength(1);
      sql.exec.mockRestore();
    });
    expect(await alarmOf(stub)).toBe(T0);
  });

  it('while tripped, a scheduleTask() from a caller, a handler and an RPC during a run writes its row and arms nothing', async () => {
    guardOptions.maxWakesPerHour = 1;
    const stub = freshObject();
    await tripped(stub, 1);
    await stub.schedule('ok', { ref: 'caller', at: T0 + MINUTE });
    expect(await alarmOf(stub)).toBeNull();

    // A handler and an RPC during the tripping run itself.
    guardOptions.maxWakesPerHour = 1;
    const other = freshObject();
    await other.schedule('ok', { ref: 'first', at: T0 });
    await runDurableObjectAlarm(other);
    await other.schedule('slow', { ref: 'r', at: T0 });
    const run = runDurableObjectAlarm(other);
    await until(() => journal.at(-1)?.task === 'slow');
    await other.schedule('ok', { ref: 'during', at: T0 + MINUTE });
    gate.open = true;
    await run;
    await inObject(other, (_instance, state) => {
      expect(rows(state).some((row) => row.ref === 'during')).toBe(true);
    });
    expect(await alarmOf(other)).toBeNull();
    expect(await tripKey(other)).toBeDefined();
  });

  it('while tripped, a start, its first call, schedule, cancel and status set no alarm', async () => {
    guardOptions.maxWakesPerHour = 1;
    const stub = freshObject();
    await tripped(stub, 1);
    const next = await evicted(stub);
    await next.touch();
    await next.schedule('ok', { ref: 'a', at: T0 + MINUTE });
    await next.cancel('ok', { ref: 'a' });
    await next.status();
    expect(await alarmOf(next)).toBeNull();
  });
});

describe('breaker shapes', () => {
  async function wakes(count: number, limit?: number): Promise<unknown> {
    if (limit !== undefined) {
      guardOptions.maxWakesPerHour = limit;
    }
    const stub = freshObject();
    await inObject(stub, async (instance) => {
      for (let wake = 0; wake < count; wake++) {
        await instance.scheduler.alarm();
      }
    });
    return tripKey(stub);
  }

  it('by default 1,000 wakes in an hour pass and the 1,001st trips', async () => {
    capture('error');
    expect(await wakes(1_000)).toBeUndefined();
    expect(await wakes(1_001)).toBeDefined();
  });

  it('with maxWakesPerHour 5, the 6th trips', async () => {
    capture('error');
    expect(await wakes(5, 5)).toBeUndefined();
    expect(await wakes(6, 5)).toBeDefined();
  });

  // The platform's clock: each wake comes at the armed time, the earliest `due_at`, and runs the one row due then.
  // One-shots are 1,001 ms apart, so no retry (60 s, then 120 s, after its attempt) shares a time: every wake runs
  // exactly one handler, a first attempt or a retry. Each handler's write-ahead commit wait, `storage.sync()`, is a
  // durable flush, measured at over half of this loop's time; the breaker counts a wake before any handler runs, so
  // the wait resolves at once here, and the write-ahead commit keeps its own test in run.integration.test.ts ("a
  // handler that kills the object does not loop").
  async function oneShotsAndRetries(
    limit: number | undefined,
    wakes: number,
  ): Promise<number | null> {
    if (limit === undefined) {
      delete guardOptions.maxWakesPerHour;
    } else {
      guardOptions.maxWakesPerHour = limit;
    }
    const stub = freshObject();
    return inObject(stub, async (instance, state) => {
      vi.spyOn(state.storage, 'sync').mockResolvedValue();
      for (let ref = 0; ref < wakes; ref++) {
        await instance.scheduler.scheduleTask(ref % 2 === 0 ? 'ok' : 'fail', {
          ref: `r${ref}`,
          at: T0 + ref * 1_001,
        });
      }
      const runs = (from: number): JournalEntry[] =>
        journal.slice(from).filter((entry) => entry.task === 'ok' || entry.task === 'fail');
      // Wakes until `wakes` have run or one trips; a trip arms nothing, so no wake follows it.
      let trippedAt: number | null = null;
      for (let wake = 1; wake <= wakes && trippedAt === null; wake++) {
        const at = await state.storage.getAlarm();
        if (at === null) {
          // Nothing armed with no trip: the caller's assertion on the wake that tripped fails.
          break;
        }
        vi.setSystemTime(at);
        const ran = journal.length;
        await instance.scheduler.alarm();
        expect(runs(ran)).toHaveLength(1);
        if (state.storage.kv.get(TRIP_KEY) !== undefined) {
          trippedAt = wake;
          expect(await state.storage.getAlarm()).toBeNull();
        }
      }
      // The shape held: first attempts, and retries up to the last.
      const attempts = new Set(runs(0).map((entry) => `${entry.task}:${String(entry.attempt)}`));
      expect(attempts).toEqual(new Set(['ok:1', 'fail:1', 'fail:2', 'fail:3']));
      return trippedAt;
    });
  }

  it('many one-shot times and failing retries: by default the 1,001st wake trips, and their own N passes N wakes', async () => {
    capture('error');
    capture('warn');
    expect(await oneShotsAndRetries(undefined, 1_001)).toBe(1_001);
    journal.length = 0;
    vi.setSystemTime(T0);
    expect(await oneShotsAndRetries(1_001, 1_002)).toBe(1_002);
  });
});

describe('breaker version', () => {
  async function trippedUnder(id: string, timestamp?: string) {
    guardOptions.maxWakesPerHour = 1;
    env.CF_VERSION_METADATA = versionOf(id, timestamp);
    const stub = freshObject();
    await tripped(stub, 1);
    expect(await tripKey(stub)).toBeDefined();
    return stub;
  }

  it('the key records the id, tag and timestamp, and status() shows them', async () => {
    const stub = await trippedUnder('v1');
    expect((await stub.status()).trip).toEqual({ at: T0, version: versionOf('v1') });
  });

  it('a start under another id clears, the first call re-arms, and a broken loop trips again under the new id', async () => {
    const stub = await trippedUnder('v1');
    env.CF_VERSION_METADATA = versionOf('v2');
    const next = await evicted(stub);
    await next.touch();
    expect(await tripKey(next)).toBeUndefined();
    expect(await alarmOf(next)).toBe(T0);
    await runDurableObjectAlarm(next);
    await runDurableObjectAlarm(next);
    expect(await tripKey(next)).toEqual({ at: T0, version: versionOf('v2') });
  });

  it('a start under the same id keeps the trip and sets no alarm', async () => {
    const stub = await trippedUnder('v1');
    const next = await evicted(stub);
    await next.touch();
    expect(await tripKey(next)).toBeDefined();
    expect(await alarmOf(next)).toBeNull();
  });

  it('a rollback to the earlier version clears a trip recorded under the later one', async () => {
    const stub = await trippedUnder('b', '2030-06-01T00:00:00.000Z');
    env.CF_VERSION_METADATA = versionOf('a', '2030-01-01T00:00:00.000Z');
    const next = await evicted(stub);
    await next.touch();
    expect(await tripKey(next)).toBeUndefined();
  });

  it('a deleted binding or an empty id at start keeps the trip', async () => {
    const stub = await trippedUnder('v1');
    delete env.CF_VERSION_METADATA;
    const noBinding = await evicted(stub);
    await noBinding.touch();
    expect(await tripKey(noBinding)).toBeDefined();
    env.CF_VERSION_METADATA = versionOf('');
    const emptyId = await evicted(noBinding);
    await emptyId.touch();
    expect(await tripKey(emptyId)).toBeDefined();
  });

  it('a trip recorded with no id never clears on start', async () => {
    guardOptions.maxWakesPerHour = 1;
    delete env.CF_VERSION_METADATA;
    const stub = freshObject();
    await tripped(stub, 1);
    expect(await tripKey(stub)).toEqual({ at: T0, version: null });
    env.CF_VERSION_METADATA = versionOf('v2');
    const next = await evicted(stub);
    await next.touch();
    expect(await tripKey(next)).toBeDefined();
  });

  it('a start under another id while paused clears the trip and sets no alarm', async () => {
    const stub = await trippedUnder('v1');
    env.CF_VERSION_METADATA = versionOf('v2');
    env.SCHEDULER_PAUSED = '1';
    const next = await evicted(stub);
    await next.touch();
    expect(await tripKey(next)).toBeUndefined();
    expect(await alarmOf(next)).toBeNull();
  });

  it('each version test left the binding as it found it', async () => {
    const own = env.CF_VERSION_METADATA?.id;
    expect(own).toMatch(/^[0-9a-f-]{36}$/);
    const stub = freshObject();
    const seen = await inObject(
      stub,
      (instance) => (instance as unknown as { env: Cloudflare.Env }).env.CF_VERSION_METADATA?.id,
    );
    expect(seen).toBe(own);
  });
});

describe('breaker loops', () => {
  for (const task of ['viaQueue', 'viaService'] as const) {
    it(`a loop through ${task} trips and holds until the manual reset`, async () => {
      guardOptions.maxWakesPerHour = 2;
      capture('error');
      const stub = freshObject();
      await stub.schedule(task, { ref: 'loop', at: T0 });
      const starts = records.starts.length;
      // The wake count lives in memory, and workerd can shut an idle object down between two calls. One open
      // request keeps the object busy across each loop's round trip, so the same instance runs every wake.
      let looping = true;
      const busy = inObject(stub, async () => {
        while (looping) {
          await new Promise((resolve) => setTimeout(resolve, 1));
        }
      });
      try {
        // Each turn counts a wake only once `runDurableObjectAlarm` reports that it ran one.
        for (let wake = 0; wake < 3; wake++) {
          await until(() => runDurableObjectAlarm(stub));
        }
      } finally {
        looping = false;
        await busy;
      }
      // The wake count lives in memory: the same instance must have run all three.
      expect(records.starts).toHaveLength(starts);
      expect(await tripKey(stub)).toBeDefined();
      // The far side of the loop lands after the trip: its row is written, and no alarm follows.
      await until(() =>
        inObject(stub, (_instance, state) =>
          rows(state).some((row) => row.task === task && row.attempts === 0),
        ),
      );
      expect(await alarmOf(stub)).toBeNull();
      await stub.resetBreaker();
      expect(await tripKey(stub)).toBeUndefined();
      expect(await alarmOf(stub)).not.toBeNull();
    });
  }
});
