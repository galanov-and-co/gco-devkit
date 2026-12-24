/**
 * Scope "task": `readTask()` reads one task by name and ref, through the same path as every read: it creates nothing, and
 * a table at an older version is brought up to date first.
 */
import { runDurableObjectAlarm } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { schedulerWithSteps } from '../src/scheduler.js';
import { TABLE, VERSION_KEY } from '../src/table.js';
import { MINUTE, T0, freshObject, inObject, startClock, stopClock, userTables } from './helpers.ts';

beforeEach(() => {
  startClock();
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(() => {
  stopClock();
  vi.restoreAllMocks();
});

describe('task', () => {
  it('reads null on an object without the table, and creates nothing', async () => {
    const stub = freshObject();
    await inObject(stub, async (instance, state) => {
      await expect(instance.scheduler.readTask('ok', { ref: 'a' })).resolves.toBeNull();
      await expect(instance.scheduler.readTask('ok')).resolves.toBeNull();
      expect(userTables(state)).toEqual([]);
    });
  });

  it('reads a task that runs once, a repeating one and an object-wide one by their own name and ref', async () => {
    const stub = freshObject();
    await stub.schedule('ok', { ref: 'once', at: T0 + MINUTE });
    await stub.schedule('ok', { ref: 'repeating', cron: '*/5 * * * *' });
    await stub.schedule('later', { at: T0 + 2 * MINUTE });
    await inObject(stub, async (instance) => {
      const { scheduler } = instance;
      await expect(scheduler.readTask('ok', { ref: 'once' })).resolves.toEqual({
        cron: null,
        dueAt: T0 + MINUTE,
        attempts: 0,
      });
      await expect(scheduler.readTask('ok', { ref: 'repeating' })).resolves.toEqual({
        cron: '*/5 * * * *',
        dueAt: T0 + 5 * MINUTE,
        attempts: 0,
      });
      await expect(scheduler.readTask('later')).resolves.toEqual({
        cron: null,
        dueAt: T0 + 2 * MINUTE,
        attempts: 0,
      });
      // Another ref, the object-wide row of a task scheduled per ref, and a ref of an object-wide task: none exists.
      await expect(scheduler.readTask('ok', { ref: 'missing' })).resolves.toBeNull();
      await expect(scheduler.readTask('ok')).resolves.toBeNull();
      await expect(scheduler.readTask('later', { ref: 'once' })).resolves.toBeNull();
    });
  });

  it('counts the tries: none before the first, one more after each failure, still there with no due time once given up', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const stub = freshObject();
    const read = () =>
      inObject(stub, (instance) => instance.scheduler.readTask('fail', { ref: 'a' }));
    await stub.schedule('fail', { ref: 'a', at: T0 + 10 * MINUTE });
    // Untried, it takes an earlier time.
    await stub.schedule('fail', { ref: 'a', at: T0 });
    expect(await read()).toEqual({ cron: null, dueAt: T0, attempts: 0 });
    for (const [at, dueAt, attempts] of [
      [T0, T0 + MINUTE, 1],
      [T0 + MINUTE, T0 + 3 * MINUTE, 2],
      [T0 + 3 * MINUTE, null, 3],
    ] as const) {
      vi.setSystemTime(at);
      expect(await runDurableObjectAlarm(stub)).toBe(true);
      expect(await read()).toEqual({ cron: null, dueAt, attempts });
    }
  });

  it('refuses a name no task has and an empty ref, as cancelTask() does', async () => {
    const stub = freshObject();
    await inObject(stub, async (instance) => {
      // @ts-expect-error -- a name the scheduler does not register
      await expect(instance.scheduler.readTask('nope')).rejects.toThrow(
        'do-scheduler: no task named "nope"',
      );
      await expect(instance.scheduler.readTask('ok', { ref: '' })).rejects.toThrow(
        /`ref` must be a non-empty string/,
      );
    });
  });

  it('brings an older table up to date before it reads', async () => {
    const stub = freshObject();
    await stub.schedule('ok', { ref: 'a', at: T0 + MINUTE });
    await inObject(stub, async (_instance, state) => {
      const applied: string[] = [];
      const scheduler = schedulerWithSteps(
        state,
        { ok: { run: () => undefined } },
        {
          options: {},
          steps: [
            (sql) => {
              applied.push('one');
              sql.exec(`ALTER TABLE ${TABLE} ADD COLUMN note TEXT`);
            },
          ],
        },
      );
      await expect(scheduler.readTask('ok', { ref: 'a' })).resolves.toEqual({
        cron: null,
        dueAt: T0 + MINUTE,
        attempts: 0,
      });
      expect(applied).toEqual(['one']);
      expect(state.storage.kv.get(VERSION_KEY)).toBe(2);
    });
  });
});
