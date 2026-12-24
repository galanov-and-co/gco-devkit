/**
 * The fixture worker: one Durable Object class that creates a scheduler the way a host does, in its constructor, and
 * delegates `alarm()` to it. Its tasks record each run in `journal`, a module value the tests read, since the tests
 * and the object share one module instance under the plugin. Handlers write nothing to storage, so a test's row
 * counts are the scheduler's own.
 */
import { DurableObject } from 'cloudflare:workers';

import { createScheduler } from '../../src/index.js';
import type {
  ScheduleWhen,
  Scheduler,
  SchedulerStatus,
  TaskRun,
  TaskTarget,
} from '../../src/index.js';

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
 * How many microtask ticks a `stray` run waits before its un-awaited `scheduleTask()`, so a test can land that call
 * anywhere in the run's end, with no mock on storage.
 */
export const strayTicks: { n: number; onLand?: () => void } = { n: 0 };

/** While `on`, the `switch` task fails; a test turns it off to see a success after failures. */
export const failSwitch = { on: true };

/** The options the next instance's scheduler takes; a test sets them and restores them. */
export const guardOptions: { maxWakesPerHour?: number } = {};

/**
 * What the object's start, its calls and its `alarm()` did, in order, across instances: the guard tests read it, since
 * the test and the object share one module instance under the pool.
 */
export const records = {
  /**
   * `start:<null|time>:<mark|nomark>`, `alarm-held`, `call:<mark|nomark>`, `alarm:<mark|nomark>`, `run-end`,
   * `setAlarm-rejected`, `rearmTwice-entered`, `rearmOnce-entered`.
   */
  order: [] as string[],
  /** Each `setAlarm` attempt: `rearm` while an entry point's re-arm runs, else `run`. */
  setAlarm: [] as string[],
  /** What each start resolved to, and `rearmPending` right after it. */
  starts: [] as { marked: boolean; pending: boolean }[],
  /** `rearmPending` as the `setAlarm` spy and the `ok` task's handler read it. */
  pendingAtSetAlarm: [] as boolean[],
  pendingInTask: [] as boolean[],
};

export function clearRecords(): void {
  records.order.length = 0;
  records.setAlarm.length = 0;
  records.starts.length = 0;
  records.pendingAtSetAlarm.length = 0;
  records.pendingInTask.length = 0;
}

/** Holds `alarm()` before the scheduler's own, polled on the object's timer as the `slow` task polls `gate`. */
export const alarmHold = { on: false };

/** Errors the fixture's storage wrappers throw; `setAlarmHeld` keeps a `setAlarm` rejection pending until cleared. */
export const faults: {
  setAlarm?: Error;
  setAlarmHeld?: boolean;
  getAlarm?: Error;
  sql?: Error;
  /** Thrown by a read of the breaker's key only. */
  kvGet?: Error;
  /** Thrown by a write of the breaker's key only. */
  kvPut?: Error;
  kvDelete?: Error;
  /** A Workers block: the Worker that `callsWorker` calls answers with this error's message. */
  workerCall?: Error;
} = {};

export function clearFaults(): void {
  for (const key of Object.keys(faults) as (keyof typeof faults)[]) {
    Reflect.deleteProperty(faults, key);
  }
}

/** A loop's message: which object to schedule `task` on. */
export interface LoopMessage {
  id: string;
  task: 'viaQueue' | 'viaService';
}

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
  | 'demote'
  | 'rewind'
  | 'later'
  | 'practical'
  | 'everySecond'
  | 'stray'
  | 'switch'
  | 'viaQueue'
  | 'viaService'
  | 'callsWorker';

export class ScheduledObject extends DurableObject {
  scheduler: Scheduler<TaskName>;
  /** Whether an entry point's re-arm is running, so the `setAlarm` wrapper can name it. */
  private rearming = false;

  constructor(ctx: DurableObjectState, env: Cloudflare.Env) {
    super(ctx, env);
    this.wrapStorage();
    this.scheduler = this.newScheduler();
    void ctx.blockConcurrencyWhile(async () => {
      // Read beside the start, through the wrapper, so a test can tell which reading this start had.
      const reading = await ctx.storage.getAlarm().catch(() => null);
      const marked = await this.scheduler.start();
      records.starts.push({ marked, pending: this.scheduler.rearmPending });
      records.order.push(
        `start:${reading === null ? 'null' : 'time'}:${marked ? 'mark' : 'nomark'}`,
      );
    });
  }

  /** Counts `setAlarm` and throws the injected errors, from the constructor on, so a start meets them too. */
  private wrapStorage(): void {
    const storage = this.ctx.storage;
    const setAlarm = storage.setAlarm.bind(storage);
    const getAlarm = storage.getAlarm.bind(storage);
    const exec = storage.sql.exec.bind(storage.sql);
    const kvGet = storage.kv.get.bind(storage.kv) as (key: string) => unknown;
    const kvPut = storage.kv.put.bind(storage.kv);
    const kvDelete = storage.kv.delete.bind(storage.kv);
    storage.setAlarm = async (time, options) => {
      records.setAlarm.push(this.rearming ? 'rearm' : 'run');
      records.pendingAtSetAlarm.push(this.scheduler.rearmPending);
      if (faults.setAlarm !== undefined) {
        while (faults.setAlarmHeld === true) {
          await new Promise((resolve) => setTimeout(resolve, 1));
        }
        records.order.push('setAlarm-rejected');
        throw faults.setAlarm;
      }
      return setAlarm(time, options);
    };
    storage.getAlarm = (options) =>
      faults.getAlarm === undefined ? getAlarm(options) : Promise.reject(faults.getAlarm);
    storage.sql.exec = ((query: string, ...bindings: unknown[]) => {
      if (faults.sql !== undefined) {
        throw faults.sql;
      }
      return exec(query, ...(bindings as SqlStorageValue[]));
    }) as SqlStorage['exec'];
    storage.kv.get = ((key: string) => {
      if (faults.kvGet !== undefined && key === '__scheduled_task.breaker') {
        throw faults.kvGet;
      }
      return kvGet(key);
    }) as typeof storage.kv.get;
    storage.kv.put = (key, value) => {
      if (faults.kvPut !== undefined && key === '__scheduled_task.breaker') {
        throw faults.kvPut;
      }
      kvPut(key, value);
    };
    storage.kv.delete = (key) => {
      if (faults.kvDelete !== undefined) {
        throw faults.kvDelete;
      }
      return kvDelete(key);
    };
  }

  /** The re-arm every entry point but `alarm()` makes first; records whether this call found the mark. */
  private async enter(): Promise<void> {
    this.rearming = true;
    let found: boolean;
    try {
      found = await this.scheduler.rearmIfPending();
    } finally {
      this.rearming = false;
    }
    records.order.push(`call:${found ? 'mark' : 'nomark'}`);
  }

  /** A scheduler with fresh memory, as a new wake builds one. */
  newScheduler(): Scheduler<TaskName> {
    const record = (task: string) => (run: TaskRun) => {
      journal.push({ task, ref: run.ref, attempt: run.attempt, at: Date.now() });
    };
    const loopBack = (task: LoopMessage['task']) => ({ id: this.ctx.id.toString(), task });
    const version = this.env.CF_VERSION_METADATA;
    // The practical check sets the limit by a var, as `wrangler dev --var` passes it.
    const maxWakesPerHour =
      guardOptions.maxWakesPerHour ??
      (this.env.SCHEDULER_MAX_WAKES === undefined
        ? undefined
        : Number(this.env.SCHEDULER_MAX_WAKES));
    return createScheduler(
      this.ctx,
      {
        ok: {
          run: (run) => {
            records.pendingInTask.push(this.scheduler.rearmPending);
            record('ok')(run);
          },
        },
        // Loops that never call `scheduleTask()` from their own handler: through a queue, and through a service binding.
        viaQueue: {
          run: async (run) => {
            record('viaQueue')(run);
            await this.env.LOOP_QUEUE.send(loopBack('viaQueue'));
          },
        },
        viaService: {
          run: async (run) => {
            record('viaService')(run);
            const { id, task } = loopBack('viaService');
            await this.env.LOOP_SERVICE.fetch(`https://fixture/loop-back?id=${id}&task=${task}`);
          },
        },
        // Calls a Worker through the service binding; a Workers block fails that call.
        callsWorker: {
          run: async (run) => {
            record('callsWorker')(run);
            const response = await this.env.LOOP_SERVICE.fetch('https://fixture/worker-call');
            if (!response.ok) {
              throw new Error(await response.text());
            }
          },
          giveUp: (run) => {
            journal.push({
              task: 'callsWorker:giveUp',
              ref: run.ref,
              attempt: run.attempt,
              at: Date.now(),
            });
          },
        },
        // Starts a scheduleTask() it does not await, as a handler that fires off a helper does.
        stray: {
          run: (run) => {
            record('stray')(run);
            void (async () => {
              for (let tick = 0; tick < strayTicks.n; tick++) {
                await Promise.resolve();
              }
              strayTicks.onLand?.();
              await this.scheduler.scheduleTask('ok', { ref: 'stray', at: Date.now() + 60_000 });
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
        // The practical check's loop: a task that schedules itself every second.
        everySecond: {
          run: async (run) => {
            record('everySecond')(run);
            await this.scheduler.scheduleTask('everySecond', {
              ref: run.ref,
              at: Date.now() + 1_000,
            });
          },
        },
        fail: {
          run: (run) => {
            record('fail')(run);
            throw new Error('fail always fails');
          },
          giveUp: (run) => {
            journal.push({
              task: 'fail:giveUp',
              ref: run.ref,
              attempt: run.attempt,
              at: Date.now(),
            });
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
            await this.scheduler.scheduleTask('again', { ref: run.ref, at: Date.now() + 120_000 });
          },
        },
        loop: {
          run: async (run) => {
            record('loop')(run);
            await this.scheduler.scheduleTask('loop', { ref: run.ref, at: Date.now() });
          },
        },
        // Cancels `ok` for `b` and moves `ok` for `c` a day out, both read as due in the same run.
        meddle: {
          run: async (run) => {
            record('meddle')(run);
            await this.scheduler.cancelTask('ok', { ref: 'b' });
            await this.scheduler.scheduleTask('ok', { ref: 'c', at: Date.now() + 86_400_000 });
          },
        },
        // Schedules `ok` for `b` to run once at this very time, which is the due time of a repeating `b`.
        demote: {
          run: async (run) => {
            record('demote')(run);
            await this.scheduler.scheduleTask('ok', { ref: 'b', at: Date.now() });
          },
        },
        // Schedules itself one minute out: the very time a failed first attempt's next try would be.
        later: {
          run: async (run) => {
            record('later')(run);
            await this.scheduler.scheduleTask('later', { ref: run.ref, at: Date.now() + 60_000 });
          },
        },
        // Schedules itself for a time long past, so it sorts ahead of every due row.
        rewind: {
          run: async (run) => {
            record('rewind')(run);
            await this.scheduler.scheduleTask('rewind', { ref: run.ref, at: 0 });
          },
        },
        arm: {
          run: async (run) => {
            record('arm')(run);
            await this.scheduler.scheduleTask('ok', { ref: 'from-arm', at: Date.now() + 300_000 });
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
      },
      {
        className: 'ScheduledObject',
        paused: this.env.SCHEDULER_PAUSED,
        ...(version === undefined ? {} : { version }),
        ...(maxWakesPerHour === undefined ? {} : { maxWakesPerHour }),
      },
    );
  }

  override async fetch(): Promise<Response> {
    await this.enter();
    return new Response('ok');
  }

  override async webSocketMessage(): Promise<void> {
    await this.enter();
  }

  override async webSocketClose(): Promise<void> {
    await this.enter();
  }

  override async webSocketError(): Promise<void> {
    await this.enter();
  }

  /** An entry point with no work of its own: the race row's calls, and the first call after a start. */
  async touch(): Promise<void> {
    await this.enter();
  }

  /** Calls the re-arm twice in one call, for the spend-limit row on a mark cleared before the first `await`. */
  async rearmTwice(): Promise<[boolean, boolean]> {
    records.order.push('rearmTwice-entered');
    const first = this.scheduler.rearmIfPending();
    const second = await this.scheduler.rearmIfPending();
    return [await first, second];
  }

  /** The second RPC of the same row: records its entry, then calls the re-arm. */
  async rearmOnce(): Promise<boolean> {
    records.order.push('rearmOnce-entered');
    return this.scheduler.rearmIfPending();
  }

  async status(): Promise<SchedulerStatus> {
    await this.enter();
    return this.scheduler.status();
  }

  async resetBreaker(): Promise<void> {
    await this.enter();
    await this.scheduler.resetBreaker();
  }

  async schedule(name: TaskName, when: ScheduleWhen): Promise<void> {
    await this.enter();
    await this.scheduler.scheduleTask(name, when);
  }

  async cancel(name: TaskName, target?: TaskTarget): Promise<void> {
    await this.enter();
    await this.scheduler.cancelTask(name, target);
  }

  /** Erases the object's storage and gives it a fresh scheduler, as a host's `eraseObject()` does. */
  async erase(): Promise<void> {
    await this.ctx.storage.deleteAll();
    this.scheduler = this.newScheduler();
  }

  /** The practical check's read-back: the alarm's time. */
  async alarmTime(): Promise<number | null> {
    await this.enter();
    return this.ctx.storage.getAlarm();
  }

  readJournal(): JournalEntry[] {
    return journal;
  }

  override async alarm(): Promise<void> {
    records.order.push('alarm-held');
    while (alarmHold.on) {
      await new Promise((resolve) => setTimeout(resolve, 1));
    }
    records.order.push(`alarm:${this.scheduler.rearmPending ? 'mark' : 'nomark'}`);
    await this.scheduler.alarm();
    records.order.push('run-end');
  }
}

/** The far side of a loop: schedules the task back on the object, due at once. */
async function scheduleLoop(env: Cloudflare.Env, message: LoopMessage): Promise<void> {
  const stub = env.SCHEDULED.get(env.SCHEDULED.idFromString(message.id));
  await stub.schedule(message.task, { ref: 'loop', at: Date.now() });
}

export default {
  async fetch(request: Request, env: Cloudflare.Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === '/loop-back') {
      await scheduleLoop(env, {
        id: url.searchParams.get('id') ?? '',
        task: url.searchParams.get('task') as LoopMessage['task'],
      });
      return new Response('ok');
    }
    if (url.pathname === '/worker-call') {
      return faults.workerCall === undefined
        ? new Response('ok')
        : new Response(faults.workerCall.message, { status: 503 });
    }
    const stub = env.SCHEDULED.getByName(url.searchParams.get('object') ?? 'practical');
    if (url.pathname === '/status') {
      return Response.json(await stub.status());
    }
    if (url.pathname === '/reset') {
      await stub.resetBreaker();
      return Response.json(await stub.status());
    }
    if (url.pathname === '/every-second') {
      await stub.schedule('everySecond', { ref: 'loop', at: Date.now() + 1_000 });
      return Response.json(await stub.status());
    }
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

  async queue(batch: MessageBatch<LoopMessage>, env: Cloudflare.Env): Promise<void> {
    for (const message of batch.messages) {
      await scheduleLoop(env, message.body);
      message.ack();
    }
  },
} satisfies ExportedHandler<Cloudflare.Env, LoopMessage>;
