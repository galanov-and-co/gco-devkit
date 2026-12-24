/**
 * Scope "run": each due task's attempt and next try are written before its handler runs; a success deletes a task
 * that runs once only if `due_at` still holds the written value; a failure waits 1 minute, then 2, and after its
 * last attempt runs `giveUp` and gets `failed_at`.
 */
import { runDurableObjectAlarm } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createScheduler } from '../src/index.js';
import { journal } from './fixture/worker.ts';
import {
  MINUTE,
  T0,
  freshObject,
  inObject,
  rows,
  sameObject,
  startClock,
  stopClock,
  userTables,
} from './helpers.ts';
import type { Stub } from './helpers.ts';

beforeEach(startClock);
afterEach(stopClock);

function alarmOf(stub: Stub): Promise<number | null> {
  return inObject(stub, (_instance, state) => state.storage.getAlarm());
}

describe('run', () => {
  it('a handler that kills the object does not loop: its attempt was written before it ran', async () => {
    const killed = freshObject();
    await killed.schedule('kill', { ref: 'r', at: T0 });
    await expect(runDurableObjectAlarm(killed)).rejects.toThrow('the kill task resets the object');
    const stub = sameObject(killed);
    await inObject(stub, (_instance, state) => {
      expect(rows(state)).toMatchObject([
        { task: 'kill', ref: 'r', attempts: 1, due_at: T0 + MINUTE, failed_at: null },
      ]);
    });
    // A retried alarm finds the task not yet due, so the handler does not run again.
    await inObject(stub, (instance) => instance.alarm());
    expect(journal.map((entry) => entry.task)).toEqual(['kill']);
    expect(await alarmOf(stub)).toBe(T0 + MINUTE);
  });

  it('keeps a task its handler scheduled again during the run', async () => {
    const stub = freshObject();
    await stub.schedule('again', { ref: 'r', at: T0 });
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    await inObject(stub, (_instance, state) => {
      expect(rows(state)).toMatchObject([
        { task: 'again', ref: 'r', attempts: 0, due_at: T0 + 2 * MINUTE },
      ]);
    });
    expect(await alarmOf(stub)).toBe(T0 + 2 * MINUTE);
  });

  it('runs a task its handler scheduled again for now in the next wake, not twice in one run', async () => {
    const stub = freshObject();
    await stub.schedule('loop', { ref: 'r', at: T0 });
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    expect(journal.map((entry) => entry.task)).toEqual(['loop']);
    expect(await alarmOf(stub)).toBe(T0);
  });

  it('a failing task runs at its due time and 1 and 3 minutes later, then gives up and gets failed_at', async () => {
    const stub = freshObject();
    await stub.schedule('fail', { ref: 'r', at: T0 });
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    expect(await alarmOf(stub)).toBe(T0 + MINUTE);
    vi.setSystemTime(T0 + MINUTE);
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    expect(await alarmOf(stub)).toBe(T0 + 3 * MINUTE);
    vi.setSystemTime(T0 + 3 * MINUTE);
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    expect(journal.map((entry) => [entry.task, entry.attempt, entry.at])).toEqual([
      ['fail', 1, T0],
      ['fail', 2, T0 + MINUTE],
      ['fail', 3, T0 + 3 * MINUTE],
      ['fail:giveUp', 3, T0 + 3 * MINUTE],
    ]);
    await inObject(stub, (_instance, state) => {
      expect(rows(state)).toMatchObject([
        { task: 'fail', attempts: 3, due_at: null, failed_at: T0 + 3 * MINUTE },
      ]);
    });
    expect(await alarmOf(stub)).toBeNull();
  });

  it('a task that succeeds on a later attempt is deleted', async () => {
    const stub = freshObject();
    await stub.schedule('flaky', { ref: 'r', at: T0 });
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    vi.setSystemTime(T0 + MINUTE);
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    expect(journal.map((entry) => entry.attempt)).toEqual([1, 2]);
    await inObject(stub, (_instance, state) => {
      expect(rows(state)).toEqual([]);
    });
  });

  it('logs a non-Error failure and a failing give-up step, and still marks the task failed', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const stub = freshObject();
    await stub.schedule('doomed', { ref: 'r', at: T0 });
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    const events = errors.mock.calls.map(([line]) => line as Record<string, unknown>);
    errors.mockRestore();
    expect(events).toEqual([
      expect.objectContaining({
        event: 'scheduler_give_up_failed',
        error: 'the give-up step fails',
      }),
      expect.objectContaining({
        event: 'scheduler_task_gave_up',
        error: 'doomed always fails',
        attempt: 1,
      }),
    ]);
    await inObject(stub, (_instance, state) => {
      expect(rows(state)).toMatchObject([{ task: 'doomed', due_at: null, failed_at: T0 }]);
    });
  });

  it('marks a row of a task the code no longer registers failed, instead of waking for it forever', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const stub = freshObject();
    await stub.schedule('ok', { ref: 'r', at: T0 + 5 * MINUTE });
    await inObject(stub, (_instance, state) => {
      state.storage.sql.exec(
        `INSERT INTO __scheduled_task (task, ref, due_at, attempts, created_at, updated_at) VALUES ('gone', '', ?, 0, ?, ?)`,
        T0,
        T0,
        T0,
      );
    });
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    expect(errors.mock.calls.map(([line]) => (line as { event: string }).event)).toEqual([
      'scheduler_task_unknown',
    ]);
    errors.mockRestore();
    await inObject(stub, (_instance, state) => {
      expect(rows(state)).toMatchObject([
        { task: 'gone', attempts: 1, due_at: null, failed_at: T0 },
        { task: 'ok', due_at: T0 + 5 * MINUTE },
      ]);
    });
    expect(await alarmOf(stub)).toBe(T0 + 5 * MINUTE);
  });

  it('runs every due task once, in due order, at most 50 a wake, each next wake armed', async () => {
    const stub = freshObject();
    for (let index = 0; index < 120; index++) {
      await stub.schedule('ok', { ref: `r${String(index).padStart(3, '0')}`, at: T0 - index });
    }
    const perWake: number[] = [];
    for (let wake = 0; wake < 3; wake++) {
      const before = journal.length;
      expect(await runDurableObjectAlarm(stub)).toBe(true);
      perWake.push(journal.length - before);
    }
    expect(perWake).toEqual([50, 50, 20]);
    expect(journal.map((entry) => entry.ref)).toEqual(
      Array.from({ length: 120 }, (_value, index) => `r${String(119 - index).padStart(3, '0')}`),
    );
    expect(await runDurableObjectAlarm(stub)).toBe(false);
    await inObject(stub, (_instance, state) => {
      expect(rows(state)).toEqual([]);
    });
  });

  for (const [variant, offset] of [
    ['now', 0],
    ['a past time', -MINUTE],
  ] as const) {
    it(`a chain of new refs due at ${variant} runs 50 links a wake, so the breaker counts it`, async () => {
      const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      await inObject(freshObject(), async (_instance, state) => {
        let links = 0;
        const scheduler = createScheduler(
          state,
          {
            link: {
              run: async ({ ref }) => {
                links += 1;
                // Bounded, so a wake that never stops fails here rather than hanging the test.
                if (links < 1_000) {
                  await scheduler.scheduleTask('link', {
                    ref: String(Number(ref) + 1),
                    at: Date.now() + offset,
                  });
                }
              },
            },
          },
          { maxWakesPerHour: 2 },
        );
        await scheduler.scheduleTask('link', { ref: '0', at: T0 });
        const perWake: number[] = [];
        for (let wake = 0; wake < 3; wake++) {
          const before = links;
          await scheduler.alarm();
          perWake.push(links - before);
        }
        expect(perWake).toEqual([50, 50, 50]);
        expect((await scheduler.status()).trip).not.toBeNull();
        expect(await state.storage.getAlarm()).toBeNull();
      });
      expect(errors.mock.calls.map(([line]) => (line as { event?: unknown }).event)).toEqual([
        'scheduler_breaker_tripped',
      ]);
    });
  }

  it('a handler that schedules 60 due refs: its wake runs 50 handlers, the next the other 11', async () => {
    await inObject(freshObject(), async (_instance, state) => {
      let runs = 0;
      const scheduler = createScheduler(state, {
        fan: {
          run: async () => {
            runs += 1;
            for (let index = 0; index < 60; index += 1) {
              await scheduler.scheduleTask('leaf', { ref: String(index), at: Date.now() });
            }
          },
        },
        leaf: {
          run: () => {
            runs += 1;
          },
        },
      });
      await scheduler.scheduleTask('fan', { at: T0 });
      const perWake: number[] = [];
      for (let wake = 0; wake < 2; wake += 1) {
        const before = runs;
        await scheduler.alarm();
        perWake.push(runs - before);
      }
      expect(perWake).toEqual([50, 11]);
      expect(rows(state)).toEqual([]);
    });
  });

  it('a row a handler cancels before its turn does not count toward the 50', async () => {
    await inObject(freshObject(), async (_instance, state) => {
      const ran: string[] = [];
      const scheduler = createScheduler(state, {
        t: {
          run: async ({ ref }) => {
            ran.push(String(ref));
            if (ref === 'r00') {
              await scheduler.cancelTask('t', { ref: 'r01' });
            }
          },
        },
      });
      for (let index = 0; index < 51; index += 1) {
        await scheduler.scheduleTask('t', {
          ref: `r${String(index).padStart(2, '0')}`,
          at: T0 - 100 + index,
        });
      }
      await scheduler.alarm();
      expect(ran).toHaveLength(50);
      expect(rows(state)).toEqual([]);
    });
  });

  it('a row its handler schedules again for a time already past runs once a wake', async () => {
    await inObject(freshObject(), async (_instance, state) => {
      let runs = 0;
      const scheduler = createScheduler(state, {
        again: {
          run: async () => {
            runs += 1;
            if (runs < 3) {
              await scheduler.scheduleTask('again', { at: Date.now() - runs });
            }
          },
        },
      });
      await scheduler.scheduleTask('again', { at: T0 });
      await scheduler.alarm();
      expect(runs).toBe(1);
    });
  });

  it('a follow-up task a handler schedules for now runs once, in the same wake, and no row is lost', async () => {
    await inObject(freshObject(), async (_instance, state) => {
      const ran: string[] = [];
      const scheduler = createScheduler(state, {
        first: {
          run: async () => {
            ran.push('first');
            await scheduler.scheduleTask('second', { at: Date.now() });
          },
        },
        second: {
          run: () => {
            ran.push('second');
          },
        },
        later: { run: () => undefined },
      });
      await scheduler.scheduleTask('first', { at: T0 });
      await scheduler.scheduleTask('later', { at: T0 + MINUTE });
      await scheduler.alarm();
      expect(ran).toEqual(['first', 'second']);
      expect(rows(state).map((row) => [row.task, row.due_at])).toEqual([['later', T0 + MINUTE]]);
      expect(await state.storage.getAlarm()).toBe(T0 + MINUTE);
    });
  });

  it('a concurrent scheduleTask() of a row read but not yet reached moves it, and it runs once at its new time', async () => {
    await inObject(freshObject(), async (_instance, state) => {
      const ran: string[] = [];
      let release = (): void => undefined;
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      let entered = (): void => undefined;
      const started = new Promise<void>((resolve) => {
        entered = resolve;
      });
      const scheduler = createScheduler(state, {
        hold: {
          run: async () => {
            ran.push('hold');
            entered();
            await held;
          },
        },
        moved: {
          run: () => {
            ran.push('moved');
          },
        },
      });
      await scheduler.scheduleTask('hold', { at: T0 - 2 });
      await scheduler.scheduleTask('moved', { at: T0 - 1 });
      const run = scheduler.alarm();
      await started;
      await scheduler.scheduleTask('moved', { at: T0 + 10 * MINUTE });
      release();
      await run;
      expect(ran).toEqual(['hold']);
      expect(rows(state).map((row) => [row.task, row.due_at, row.attempts])).toEqual([
        ['moved', T0 + 10 * MINUTE, 0],
      ]);
      expect(await state.storage.getAlarm()).toBe(T0 + 10 * MINUTE);
      vi.setSystemTime(T0 + 10 * MINUTE);
      await scheduler.alarm();
      expect(ran).toEqual(['hold', 'moved']);
      expect(rows(state)).toEqual([]);
    });
  });

  it('refuses a name not in the task map, a bad time and a bad ref', async () => {
    const stub = freshObject();
    await inObject(stub, async (instance) => {
      const untyped = instance.scheduler as unknown as {
        scheduleTask(name: string, when: { ref?: unknown; at: unknown }): Promise<void>;
        cancelTask(name: string, target?: { ref?: unknown }): Promise<void>;
      };
      await expect(untyped.scheduleTask('unknown', { at: T0 })).rejects.toThrow(
        'no task named "unknown"',
      );
      await expect(untyped.cancelTask('unknown')).rejects.toThrow('no task named "unknown"');
      await expect(untyped.scheduleTask('toString', { at: T0 })).rejects.toThrow(
        'no task named "toString"',
      );
      await expect(untyped.scheduleTask('ok', { at: Number.NaN })).rejects.toThrow(
        '`at` must be a whole number',
      );
      await expect(untyped.scheduleTask('ok', { at: String(T0) })).rejects.toThrow(
        '`at` must be a whole number',
      );
      await expect(untyped.scheduleTask('ok', { at: T0 + 0.5 })).rejects.toThrow(
        '`at` must be a whole number',
      );
      await expect(untyped.scheduleTask('ok', { ref: '', at: T0 })).rejects.toThrow(
        '`ref` must be a non-empty string',
      );
      await expect(untyped.cancelTask('ok', { ref: 7 })).rejects.toThrow(
        '`ref` must be a non-empty string',
      );
    });
  });

  it('refuses a task map or options it cannot run', async () => {
    const stub = freshObject();
    await inObject(stub, (_instance, state) => {
      const create = createScheduler as unknown as (
        ctx: DurableObjectState,
        tasks: unknown,
        options?: unknown,
      ) => unknown;
      expect(() => create(state, { x: {} })).toThrow('task "x" has no `run` function');
      for (const attempts of [0, 1.5, Number.NaN]) {
        expect(() => create(state, { x: { run: () => undefined, attempts } })).toThrow(
          'task "x" needs `attempts` to be a whole number of at least 1',
        );
      }
      for (const maxWakesPerHour of [0, 2.5]) {
        expect(() => create(state, { x: { run: () => undefined } }, { maxWakesPerHour })).toThrow(
          '`maxWakesPerHour` must be a whole number of at least 1',
        );
      }
      expect(() =>
        create(state, { x: { run: () => undefined, attempts: 2 } }, { maxWakesPerHour: 60 }),
      ).not.toThrow();
      expect(userTables(state)).toEqual([]);
    });
  });

  it('a task with no give-up step that fails its last attempt is marked failed and logged', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const stub = freshObject();
    await inObject(stub, async (_instance, state) => {
      const scheduler = createScheduler(state, {
        bare: {
          attempts: 1,
          run: () => {
            throw new Error('bare fails');
          },
        },
      });
      await scheduler.scheduleTask('bare', { ref: 'a', at: T0 });
      await scheduler.alarm();
      expect(rows(state)).toEqual([
        expect.objectContaining({
          task: 'bare',
          ref: 'a',
          due_at: null,
          attempts: 1,
          failed_at: T0,
        }),
      ]);
    });
    expect(errors.mock.calls.map(([line]): unknown => line)).toEqual([
      expect.objectContaining({
        event: 'scheduler_task_gave_up',
        task: 'bare',
        error: 'bare fails',
      }),
    ]);
  });

  it('a row an earlier handler cancelled or moved after the due read does not run', async () => {
    const stub = freshObject();
    await stub.schedule('meddle', { ref: 'a', at: T0 - 2 });
    await stub.schedule('ok', { ref: 'b', at: T0 - 1 });
    await stub.schedule('ok', { ref: 'c', at: T0 - 1 });
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    expect(journal.map((entry) => [entry.task, entry.ref])).toEqual([['meddle', 'a']]);
    await inObject(stub, async (_instance, state) => {
      expect(rows(state).map((row) => [row.task, row.ref, row.due_at, row.attempts])).toEqual([
        ['ok', 'c', T0 + 24 * 60 * MINUTE, 0],
      ]);
      expect(await state.storage.getAlarm()).toBe(T0 + 24 * 60 * MINUTE);
    });
  });

  it('a repeating row an earlier handler schedules once at its own due time runs once and is gone', async () => {
    const stub = freshObject();
    await stub.schedule('ok', { ref: 'b', cron: '*/5 * * * *' });
    await stub.schedule('demote', { ref: 'a', at: T0 + 5 * MINUTE - 1 });
    vi.setSystemTime(T0 + 5 * MINUTE);
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    vi.setSystemTime(T0 + 10 * MINUTE);
    await runDurableObjectAlarm(stub);
    expect(journal.filter((entry) => entry.task === 'ok' && entry.ref === 'b')).toHaveLength(1);
    await inObject(stub, async (_instance, state) => {
      expect(rows(state)).toEqual([]);
      expect(await state.storage.getAlarm()).toBeNull();
    });
  });

  it('keeps a task its handler scheduled again for the very time the write-ahead wrote', async () => {
    const stub = freshObject();
    await stub.schedule('later', { ref: 'r', at: T0 });
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    await inObject(stub, async (_instance, state) => {
      // The write-ahead set attempt 1's next try, T0 + 1 minute; the handler scheduled T0 + 1 minute too.
      expect(rows(state).map((row) => [row.task, row.ref, row.due_at, row.attempts])).toEqual([
        ['later', 'r', T0 + MINUTE, 0],
      ]);
      expect(await state.storage.getAlarm()).toBe(T0 + MINUTE);
    });
  });

  it('refuses an object without SQLite storage at construction', () => {
    const ctx = { storage: {} } as unknown as DurableObjectState;
    expect(() => createScheduler(ctx, { ok: { run: () => undefined } })).toThrow(
      'the object has no SQLite storage',
    );
  });

  it('logs a failure whose value has no string form and still runs the rest', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const stub = freshObject();
    await inObject(stub, async (_instance, state) => {
      const ran: string[] = [];
      const scheduler = createScheduler(state, {
        odd: {
          attempts: 1,
          run: () => {
            ran.push('odd');
            // A thrown value with no string form: `String()` throws for it.
            throw Object.create(null);
          },
        },
        next: {
          run: () => {
            ran.push('next');
          },
        },
      });
      await scheduler.scheduleTask('odd', { ref: 'a', at: T0 - 1 });
      await scheduler.scheduleTask('next', { ref: 'a', at: T0 });
      await expect(scheduler.alarm()).resolves.toBeUndefined();
      expect(ran).toEqual(['odd', 'next']);
    });
    expect(errors.mock.calls.map(([line]): unknown => line)).toEqual([
      expect.objectContaining({
        event: 'scheduler_task_gave_up',
        task: 'odd',
        error: '[object Object]',
      }),
    ]);
  });

  it('rows that ran and were scheduled again into the past run once a wake; at 50 the row behind waits', async () => {
    const under = freshObject();
    for (let index = 0; index < 49; index += 1) {
      await under.schedule('rewind', { ref: `r${String(index)}`, at: T0 - 100 });
    }
    await under.schedule('ok', { ref: 'behind', at: T0 - 50 });
    expect(await runDurableObjectAlarm(under)).toBe(true);
    expect(journal.filter((entry) => entry.task === 'rewind')).toHaveLength(49);
    expect(journal.filter((entry) => entry.task === 'ok').map((entry) => entry.ref)).toEqual([
      'behind',
    ]);
    journal.length = 0;
    const full = freshObject();
    for (let index = 0; index < 50; index += 1) {
      await full.schedule('rewind', { ref: `r${String(index)}`, at: T0 - 100 });
    }
    await full.schedule('ok', { ref: 'behind', at: T0 - 50 });
    expect(await runDurableObjectAlarm(full)).toBe(true);
    expect(journal.filter((entry) => entry.task === 'rewind')).toHaveLength(50);
    expect(journal.filter((entry) => entry.task === 'ok')).toEqual([]);
    // 101 rows across two objects and two alarm runs: 53.9 s on a loaded CI runner, past the package's 40 s. The
    // bound is that worst case doubled and rounded up, as the package's is.
  }, 120_000);

  it('a task scheduled again during its failing last attempt neither gives up nor is marked failed', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const warnings = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const stub = freshObject();
    await inObject(stub, async (_instance, state) => {
      const gaveUp: string[] = [];
      const scheduler = createScheduler(state, {
        turn: {
          attempts: 1,
          run: async ({ ref }) => {
            await scheduler.scheduleTask('turn', { ref, at: Date.now() + 10 * MINUTE });
            throw new Error('turn fails after scheduling itself again');
          },
          giveUp: () => {
            gaveUp.push('turn');
          },
        },
      });
      await scheduler.scheduleTask('turn', { ref: 'r', at: T0 });
      await scheduler.alarm();
      expect(gaveUp).toEqual([]);
      expect(rows(state).map((row) => [row.due_at, row.attempts, row.failed_at])).toEqual([
        [T0 + 10 * MINUTE, 0, null],
      ]);
      expect(await state.storage.getAlarm()).toBe(T0 + 10 * MINUTE);
    });
    expect(errors).not.toHaveBeenCalled();
    // The failure is still logged, with no next try: the task's next run is the one its handler scheduled.
    expect(warnings.mock.calls).toEqual([
      [
        {
          event: 'scheduler_task_failed',
          level: 'warn',
          task: 'turn',
          ref: 'r',
          attempt: 1,
          error: 'turn fails after scheduling itself again',
          errorName: 'Error',
        },
      ],
    ]);
  });
});
