// The workerd host of tests/workers/durable: a Durable Object, `Waiter`, that answers its request at once and then
// waits on an image job of the edge build, with a Pi run beside it, while the fal it calls is the scripted one of
// fal-script.ts. Local only, never deployed.
//
// `POST /start` starts the work and answers before any of it is done. With `heartbeat`, an alarm is armed every
// HEARTBEAT_MS while the work is pending, as nightale's `Household` arms its own, so the object always has an event
// due before `workerd`'s idle eviction. Every construction counts itself in the object's storage, so a test reads
// whether the object was made again during the wait. What the work, each alarm and a later request see of the run
// folder under `/tmp` is reported to the script host, and `GET /state` answers what the storage holds.
import { builtin, createAgent, type RunStreamEvent } from '@galanov-and-co/agent';
import { DurableObject } from 'cloudflare:workers';
import { existsSync, readFileSync } from 'node:fs';

import { pi } from '@galanov-and-co/agent-pi';

/** Under `workerd`'s 10 s idle eviction, as `Household`'s 30 s is under production's 70 s. */
export const HEARTBEAT_MS = 5000;

/** The reference the image job uploads: a PNG's signature and some bytes. */
const REFERENCE = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 9, 9, 9]);
const MODEL = { harness: 'pi', id: 'openai/gpt-5-nano' } as const;

export interface Start {
  readonly scenario: string;
  readonly heartbeat: boolean;
  readonly run: boolean;
  /** In place of the job: a wait on a timer alone, this long. */
  readonly sleepMs?: number;
}

export interface State {
  readonly constructed: number;
  readonly alarms: number;
  /** When each alarm ran, on the object's clock, in order. */
  readonly alarmAt: number[];
  readonly runId: string | null;
  /** This instance of the object: a new one after each construction. */
  readonly instance: string;
  /** Whether this request sees the run folder. */
  readonly folder: boolean;
}

const folderOf = (runId: string): string => `/tmp/agent/${runId}`;

/** What the case can read of the run folder from where it is called. */
function seen(runId: string): { folder: boolean; note: string | null } {
  const folder = existsSync(folderOf(runId));
  let note: string | null = null;
  try {
    note = readFileSync(`${folderOf(runId)}/note.txt`, 'utf8');
  } catch {
    note = null;
  }
  return { folder, note };
}

async function report(scenario: string, body: Record<string, unknown>): Promise<void> {
  await fetch('https://fal-script.test/report', {
    method: 'POST',
    body: JSON.stringify({ name: scenario, ...body }),
  });
}

export class Waiter extends DurableObject {
  #pending = false;
  #heartbeat = false;
  #scenario = '';
  #runId = '';
  readonly #instance = crypto.randomUUID();

  constructor(ctx: ConstructorParameters<typeof DurableObject>[0], env: unknown) {
    super(ctx, env);
    void ctx.blockConcurrencyWhile(async () => {
      const constructed = (await ctx.storage.get<number>('constructed')) ?? 0;
      await ctx.storage.put('constructed', constructed + 1);
    });
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === '/start') {
      const start = (await request.json()) as Start;
      this.#scenario = start.scenario;
      this.#heartbeat = start.heartbeat;
      this.#runId = crypto.randomUUID();
      this.#pending = true;
      await this.ctx.storage.put('runId', this.#runId);
      void this.#work(start).finally(() => {
        this.#pending = false;
      });
      if (start.heartbeat) await this.#syncAlarm();
      return Response.json({ runId: this.#runId, instance: this.#instance });
    }
    const runId = (await this.ctx.storage.get<string>('runId')) ?? null;
    const state: State = {
      constructed: (await this.ctx.storage.get<number>('constructed')) ?? 0,
      alarms: (await this.ctx.storage.get<number>('alarms')) ?? 0,
      alarmAt: (await this.ctx.storage.get<number[]>('alarmAt')) ?? [],
      runId,
      instance: this.#instance,
      folder: runId === null ? false : existsSync(folderOf(runId)),
    };
    return Response.json(state);
  }

  async alarm(): Promise<void> {
    const alarms = ((await this.ctx.storage.get<number>('alarms')) ?? 0) + 1;
    await this.ctx.storage.put('alarms', alarms);
    const alarmAt = (await this.ctx.storage.get<number[]>('alarmAt')) ?? [];
    await this.ctx.storage.put('alarmAt', [...alarmAt, Date.now()]);
    if (this.#runId !== '' && alarms === 1)
      await report(this.#scenario, { report: 'alarm', ...seen(this.#runId) });
    if (this.#pending && this.#heartbeat) await this.#syncAlarm();
  }

  /** The instance, and the constructions its storage counted. */
  async #self(): Promise<{ instance: string; constructed: number }> {
    return {
      instance: this.#instance,
      constructed: (await this.ctx.storage.get<number>('constructed')) ?? 0,
    };
  }

  /** Arms the heartbeat unless an alarm is armed sooner: `Household`'s `#syncAlarm`. */
  async #syncAlarm(): Promise<void> {
    const next = Date.now() + HEARTBEAT_MS;
    const armed = await this.ctx.storage.getAlarm();
    if (armed === null || armed > next) await this.ctx.storage.setAlarm(next);
  }

  async #work(start: Start): Promise<void> {
    const { scenario } = start;
    const runId = this.#runId;
    try {
      const agent = createAgent({
        harnesses: { pi: pi({ auth: { provider: 'fal', apiKey: scenario } }) },
        tools: [builtin('all')],
      });
      const running = start.run
        ? (async () => {
            const events: RunStreamEvent[] = [];
            for await (const event of agent.run({
              input: 'Write the note, then read it.',
              model: MODEL,
              tooling: 'builtin',
              runId,
            }))
              events.push(event);
            const last = events.at(-1);
            await report(scenario, {
              report: 'run',
              last: last?.type === 'done' ? { type: 'done', text: last.text } : last,
              ...seen(runId),
            });
          })()
        : Promise.resolve();
      if (start.sleepMs !== undefined) {
        await new Promise((resolve) => setTimeout(resolve, start.sleepMs));
        await report(scenario, { report: 'waited', ...(await this.#self()) });
        return;
      }
      const job = await agent.image({
        model: 'image-high',
        input: { prompt: 'a heron', images: [REFERENCE] },
      });
      const state = await job.wait();
      const bytes = state.status === 'finished' ? await state.files[0]!.bytes() : undefined;
      await running;
      await report(scenario, {
        report: 'waited',
        status: state.status,
        cost: state.status === 'in_progress' ? null : state.cost,
        bytes: bytes === undefined ? null : Array.from(bytes),
        ...seen(runId),
        ...(await this.#self()),
      });
    } catch (error) {
      await report(scenario, {
        report: 'waited',
        error: error instanceof Error ? `${error.name}: ${error.message}` : String(error),
      });
    }
  }
}

/** The Worker's own `fetch` is not used: the tests call the Durable Object by its binding. */
export default { fetch: (): Response => new Response('gco-agent durable object test host') };
