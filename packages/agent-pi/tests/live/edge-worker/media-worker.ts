/**
 * The live edge-media case's Worker, on the key its binding holds; every request makes its own agent. `/submit`
 * runs `image()` with the package, `count` times one after another on the same reference, given as bytes or as a
 * link, and answers each job's id and meta the moment fal accepted it, with every event the `onEvent` sink received
 * (none: `image()` from code logs nothing). `/status` takes an id in another request and reads the job once,
 * `image.get(id).status()`; `/collect` waits for it and reads each file's bytes.
 */
import { createAgent, onEvent, type JobMeta, type LogEvent } from '@galanov-and-co/agent';

import { pi } from '@galanov-and-co/agent-pi';

interface Env {
  readonly AGENT_LIVE_FAL_KEY: string;
}

export interface SubmitAsked {
  readonly prompt: string;
  /** The reference image, base64; or `link`. */
  readonly image?: string;
  /** The reference as an `https:` link. */
  readonly link?: string;
  readonly size: string;
  readonly model: { readonly harness: 'pi'; readonly id: string; readonly effort: 'low' };
  /** How many jobs to start on the same reference, one after another (default 1). */
  readonly count?: number;
}

export interface SubmitAnswered {
  readonly jobs: readonly { readonly id: string; readonly meta: JobMeta }[];
  /** Every event the `onEvent` sink received, in order. */
  readonly events: readonly LogEvent[];
}

export interface JobAsked {
  readonly id: string;
}

export interface StatusAnswered {
  readonly status: string;
  readonly files: number;
}

export interface CollectAnswered {
  readonly status: string;
  readonly cost?: unknown;
  readonly error?: unknown;
  /** Each file's size and first bytes, and its URL, which the test keeps in memory and never logs. */
  readonly files: readonly {
    readonly bytes: number;
    readonly head: string;
    readonly url: string;
  }[];
}

const bytesOf = (base64: string): Uint8Array =>
  Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));

const agentOn = (env: Env, events?: LogEvent[]) =>
  createAgent({
    harnesses: { pi: pi({ auth: { provider: 'fal', apiKey: env.AGENT_LIVE_FAL_KEY } }) },
    ...(events === undefined ? {} : { eventLog: [onEvent((event) => events.push(event))] }),
  });

async function submit(asked: SubmitAsked, env: Env): Promise<SubmitAnswered> {
  const events: LogEvent[] = [];
  const agent = agentOn(env, events);
  const reference = asked.link === undefined ? bytesOf(asked.image!) : new URL(asked.link);
  const jobs: { id: string; meta: JobMeta }[] = [];
  for (let n = 0; n < (asked.count ?? 1); n++) {
    const job = await agent.image({
      input: { prompt: asked.prompt, images: [reference], size: asked.size },
      model: asked.model,
    });
    jobs.push({ id: job.id, meta: job.meta });
  }
  return { jobs, events };
}

async function status(asked: JobAsked, env: Env): Promise<StatusAnswered> {
  const state = await agentOn(env).image.get(asked.id).status();
  return { status: state.status, files: state.status === 'finished' ? state.files.length : 0 };
}

async function collect(asked: JobAsked, env: Env): Promise<CollectAnswered> {
  const state = await agentOn(env).image.get(asked.id).wait();
  if (state.status !== 'finished') {
    return {
      status: state.status,
      ...(state.status === 'failed' ? { error: state.error, cost: state.cost } : {}),
      files: [],
    };
  }
  const files = await Promise.all(
    state.files.map(async (file) => {
      const data = await file.bytes();
      const head = [...data.slice(0, 8)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
      return { bytes: data.length, head, url: file.url };
    }),
  );
  return { status: state.status, cost: state.cost, files };
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const path = new URL(request.url).pathname;
    if (path === '/submit')
      return Response.json(await submit((await request.json()) as SubmitAsked, env));
    if (path === '/status')
      return Response.json(await status((await request.json()) as JobAsked, env));
    if (path === '/collect')
      return Response.json(await collect((await request.json()) as JobAsked, env));
    return new Response('not found', { status: 404 });
  },
};
