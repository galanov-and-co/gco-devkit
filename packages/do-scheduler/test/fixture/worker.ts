/**
 * The fixture worker: one Durable Object class that creates a scheduler the way a host does, in its constructor, and
 * delegates `alarm()` to it. Its tasks record each run in `journal`, a module value the tests read, since the tests
 * and the object share one module instance under the plugin. Handlers write nothing to storage, so a test's row
 * counts are the scheduler's own.
 */
import { DurableObject } from 'cloudflare:workers';

import { createScheduler } from '../../src/index.js';
import type { ScheduleWhen, Scheduler, TaskRun, TaskTarget } from '../../src/index.js';

export interface JournalEntry {
  task: string;
  ref: string | undefined;
  attempt: number;
  at: number;
}

/** Every task run and give-up, in order, across objects. */
export const journal: JournalEntry[] = [];

/**
 * A gate a `slow` run waits on, so a test can call into the object while a run is in flight. The run polls the flag
 * on its own timer: a promise the test resolved would resume the handler in the test's context, not the object's.
 */
export const gate = { open: false };

/**
 * How many microtask ticks a `stray` run waits before its un-awaited `schedule()`, so a test can land that call
 * anywhere in the run's end, with no mock on storage.
 */
export const strayTicks: { n: number; onLand?: () => void } = { n: 0 };

/** While `on`, the `switch` task fails; a test turns it off to see a success after failures. */
export const failSwitch = { on: true };

type TaskName =
  | 'ok'
  | 'fail'
  | 'flaky'
  | 'doomed'
  | 'kill'
  | 'again'
  | 'loop'
  | 'arm'
  | 'slow'
  | 'meddle'
  | 'rewind'
  | 'later'
  | 'practical'
  | 'stray'
  | 'switch';

export class ScheduledObject extends DurableObject {
  scheduler: Scheduler<TaskName>;

  constructor(ctx: DurableObjectState, env: Cloudflare.Env) {
    super(ctx, env);
    this.scheduler = this.newScheduler();
  }

  /** A scheduler with fresh memory, as a new wake builds one. */
  private newScheduler(): Scheduler<TaskName> {
    const record = (task: string) => (run: TaskRun) => {
      journal.push({ task, ref: run.ref, attempt: run.attempt, at: Date.now() });
    };
    return createScheduler(this.ctx, {
      ok: { run: record('ok') },
      // Starts a schedule() it does not await, as a handler that fires off a helper does.
      stray: {
        run: (run) => {
          record('stray')(run);
          void (async () => {
            for (let tick = 0; tick < strayTicks.n; tick++) {
              await Promise.resolve();
            }
            strayTicks.onLand?.();
            await this.scheduler.schedule('ok', { ref: 'stray', at: Date.now() + 60_000 });
          })();
        },
      },
      // The practical check's task under `wrangler dev`: it records its run and logs it, so the dev log shows the fire.
      practical: {
        run: (run) => {
          record('practical')(run);
          console.info({
            event: 'fixture_task_ran',
            level: 'info',
            task: 'practical',
            ref: run.ref,
          });
        },
      },
      fail: {
        run: (run) => {
          record('fail')(run);
          throw new Error('fail always fails');
        },
        giveUp: (run) => {
          journal.push({ task: 'fail:giveUp', ref: run.ref, attempt: run.attempt, at: Date.now() });
        },
      },
      switch: {
        run: (run) => {
          record('switch')(run);
          if (failSwitch.on) {
            throw new Error('switch is on');
          }
        },
      },
      flaky: {
        attempts: 2,
        run: (run) => {
          record('flaky')(run);
          if (run.attempt === 1) {
            throw new Error('flaky fails once');
          }
        },
      },
      doomed: {
        attempts: 1,
        run: (run) => {
          record('doomed')(run);
          // A non-Error rejection, and a give-up step that fails too: both are logged, neither escapes the run.
          // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- the case under test
          return Promise.reject('doomed always fails');
        },
        giveUp: () => {
          throw new Error('the give-up step fails');
        },
      },
      kill: {
        run: (run) => {
          record('kill')(run);
          this.ctx.abort('the kill task resets the object');
        },
      },
      again: {
        run: async (run) => {
          record('again')(run);
          await this.scheduler.schedule('again', { ref: run.ref, at: Date.now() + 120_000 });
        },
      },
      loop: {
        run: async (run) => {
          record('loop')(run);
          await this.scheduler.schedule('loop', { ref: run.ref, at: Date.now() });
        },
      },
      // Cancels `ok` for `b` and moves `ok` for `c` a day out, both read as due in the same run.
      meddle: {
        run: async (run) => {
          record('meddle')(run);
          await this.scheduler.cancel('ok', { ref: 'b' });
          await this.scheduler.schedule('ok', { ref: 'c', at: Date.now() + 86_400_000 });
        },
      },
      // Schedules itself one minute out: the very time a failed first attempt's next try would be.
      later: {
        run: async (run) => {
          record('later')(run);
          await this.scheduler.schedule('later', { ref: run.ref, at: Date.now() + 60_000 });
        },
      },
      // Schedules itself for a time long past, so it sorts ahead of every due row.
      rewind: {
        run: async (run) => {
          record('rewind')(run);
          await this.scheduler.schedule('rewind', { ref: run.ref, at: 0 });
        },
      },
      arm: {
        run: async (run) => {
          record('arm')(run);
          await this.scheduler.schedule('ok', { ref: 'from-arm', at: Date.now() + 300_000 });
        },
      },
      slow: {
        run: async (run) => {
          record('slow')(run);
          while (!gate.open) {
            await new Promise((resolve) => setTimeout(resolve, 5));
          }
        },
      },
    });
  }

  async schedule(name: TaskName, when: ScheduleWhen): Promise<void> {
    await this.scheduler.schedule(name, when);
  }

  async cancel(name: TaskName, target?: TaskTarget): Promise<void> {
    await this.scheduler.cancel(name, target);
  }

  /** Erases the object's storage and gives it a fresh scheduler, as a host's `eraseObject()` does. */
  async erase(): Promise<void> {
    await this.ctx.storage.deleteAll();
    this.scheduler = this.newScheduler();
  }

  /** The practical check's read-back: the alarm's time. */
  async alarmTime(): Promise<number | null> {
    return this.ctx.storage.getAlarm();
  }

  readJournal(): JournalEntry[] {
    return journal;
  }

  override async alarm(): Promise<void> {
    await this.scheduler.alarm();
  }
}

export default {
  async fetch(request: Request, env: Cloudflare.Env): Promise<Response> {
    const url = new URL(request.url);
    const stub = env.SCHEDULED.getByName(url.searchParams.get('object') ?? 'practical');
    if (url.pathname === '/schedule-cron') {
      const cron = url.searchParams.get('cron') ?? '* * * * *';
      await stub.schedule('practical', { ref: url.searchParams.get('ref') ?? 'cron', cron });
      return Response.json({ cron, alarm: await stub.alarmTime() });
    }
    if (url.pathname === '/schedule') {
      const at = Date.now() + Number(url.searchParams.get('in') ?? '10000');
      await stub.schedule('practical', { ref: url.searchParams.get('ref') ?? 'check', at });
      return Response.json({ scheduledFor: at, alarm: await stub.alarmTime() });
    }
    if (url.pathname === '/alarm') {
      return Response.json({
        now: Date.now(),
        alarm: await stub.alarmTime(),
        journal: await stub.readJournal(),
      });
    }
    return new Response('not found', { status: 404 });
  },
} satisfies ExportedHandler<Cloudflare.Env>;
