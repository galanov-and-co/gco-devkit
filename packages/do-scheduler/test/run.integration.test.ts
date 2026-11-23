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

  it('runs every due task in one run, a batch at a time, in due order', async () => {
    const stub = freshObject();
    for (let index = 0; index < 120; index++) {
      await stub.schedule('ok', { ref: `r${String(index).padStart(3, '0')}`, at: T0 - index });
    }
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    expect(journal).toHaveLength(120);
    expect(journal[0]?.ref).toBe('r119');
    expect(journal[119]?.ref).toBe('r000');
    await inObject(stub, (_instance, state) => {
      expect(rows(state)).toEqual([]);
    });
  });

  it('refuses a name not in the task map, a bad time and a bad ref', async () => {
    const stub = freshObject();
    await inObject(stub, async (instance) => {
      const untyped = instance.scheduler as unknown as {
        schedule(name: string, when: { ref?: unknown; at: unknown }): Promise<void>;
        cancel(name: string, target?: { ref?: unknown }): Promise<void>;
      };
      await expect(untyped.schedule('unknown', { at: T0 })).rejects.toThrow(
        'no task named "unknown"',
      );
      await expect(untyped.cancel('unknown')).rejects.toThrow('no task named "unknown"');
      await expect(untyped.schedule('toString', { at: T0 })).rejects.toThrow(
        'no task named "toString"',
      );
      await expect(untyped.schedule('ok', { at: Number.NaN })).rejects.toThrow(
        '`at` must be a whole number',
      );
      await expect(untyped.schedule('ok', { at: String(T0) })).rejects.toThrow(
        '`at` must be a whole number',
      );
      await expect(untyped.schedule('ok', { at: T0 + 0.5 })).rejects.toThrow(
        '`at` must be a whole number',
      );
      await expect(untyped.schedule('ok', { ref: '', at: T0 })).rejects.toThrow(
        '`ref` must be a non-empty string',
      );
      await expect(untyped.cancel('ok', { ref: 7 })).rejects.toThrow(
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
      await scheduler.schedule('bare', { ref: 'a', at: T0 });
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
      await scheduler.schedule('odd', { ref: 'a', at: T0 - 1 });
      await scheduler.schedule('next', { ref: 'a', at: T0 });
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

  it('rows that ran and were scheduled again into the past never crowd out a due row behind them', async () => {
    const stub = freshObject();
    for (let index = 0; index < 50; index += 1) {
      await stub.schedule('rewind', { ref: `r${String(index)}`, at: T0 - 100 });
    }
    await stub.schedule('ok', { ref: 'behind', at: T0 - 50 });
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    expect(journal.filter((entry) => entry.task === 'rewind')).toHaveLength(50);
    expect(journal.filter((entry) => entry.task === 'ok').map((entry) => entry.ref)).toEqual([
      'behind',
    ]);
  });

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
            await scheduler.schedule('turn', { ref, at: Date.now() + 10 * MINUTE });
            throw new Error('turn fails after scheduling itself again');
          },
          giveUp: () => {
            gaveUp.push('turn');
          },
        },
      });
      await scheduler.schedule('turn', { ref: 'r', at: T0 });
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
