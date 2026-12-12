/**
 * Scope "task": `task()` reads one task by name and ref, through the same path as every read: it creates nothing, and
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
      await expect(instance.scheduler.task('ok', { ref: 'a' })).resolves.toBeNull();
      await expect(instance.scheduler.task('ok')).resolves.toBeNull();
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
      await expect(scheduler.task('ok', { ref: 'once' })).resolves.toEqual({
        cron: null,
        dueAt: T0 + MINUTE,
      });
      await expect(scheduler.task('ok', { ref: 'repeating' })).resolves.toEqual({
        cron: '*/5 * * * *',
        dueAt: T0 + 5 * MINUTE,
      });
      await expect(scheduler.task('later')).resolves.toEqual({
        cron: null,
        dueAt: T0 + 2 * MINUTE,
      });
      // Another ref, the object-wide row of a task scheduled per ref, and a ref of an object-wide task: none exists.
      await expect(scheduler.task('ok', { ref: 'missing' })).resolves.toBeNull();
      await expect(scheduler.task('ok')).resolves.toBeNull();
      await expect(scheduler.task('later', { ref: 'once' })).resolves.toBeNull();
    });
  });

  it('reads a task that ran out of attempts with no next run as a row without a due time', async () => {
    const stub = freshObject();
    await stub.schedule('doomed', { ref: 'a', at: T0 });
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    await inObject(stub, async (instance) => {
      await expect(instance.scheduler.task('doomed', { ref: 'a' })).resolves.toEqual({
        cron: null,
        dueAt: null,
      });
    });
  });

  it('refuses a name no task has and an empty ref, as cancel() does', async () => {
    const stub = freshObject();
    await inObject(stub, async (instance) => {
      // @ts-expect-error -- a name the scheduler does not register
      await expect(instance.scheduler.task('nope')).rejects.toThrow(
        'do-scheduler: no task named "nope"',
      );
      await expect(instance.scheduler.task('ok', { ref: '' })).rejects.toThrow(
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
      await expect(scheduler.task('ok', { ref: 'a' })).resolves.toEqual({
        cron: null,
        dueAt: T0 + MINUTE,
      });
      expect(applied).toEqual(['one']);
      expect(state.storage.kv.get(VERSION_KEY)).toBe(2);
    });
  });
});
