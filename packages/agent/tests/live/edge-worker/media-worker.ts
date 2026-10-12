/**
 * The live edge-media case's Worker, two requests on the key its binding holds. `/submit` runs `image()` with the
 * package and answers with the job's id and meta the moment fal accepted it, and every event the `onEvent` sink
 * received (none: `image()` from code logs nothing). `/collect` takes that id in another request, `image.get(id)`,
 * waits for the job and reads each file's bytes.
 */
import { createAgent, onEvent, type JobMeta, type LogEvent } from '@galanov-and-co/agent';

interface Env {
  readonly AGENT_LIVE_FAL_KEY: string;
}

export interface SubmitAsked {
  readonly prompt: string;
  /** The reference image, base64. */
  readonly image: string;
  readonly size: string;
  readonly model: { readonly harness: 'pi'; readonly id: string; readonly effort: 'low' };
}

export interface SubmitAnswered {
  readonly id: string;
  readonly meta: JobMeta;
  /** Every event the `onEvent` sink received, in order. */
  readonly events: readonly LogEvent[];
}

export interface CollectAsked {
  readonly id: string;
}

export interface CollectAnswered {
  readonly status: string;
  readonly cost?: unknown;
  readonly error?: unknown;
  readonly files: readonly { readonly bytes: number; readonly head: string }[];
}

const bytesOf = (base64: string): Uint8Array =>
  Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));

async function submit(asked: SubmitAsked, env: Env): Promise<SubmitAnswered> {
  const events: LogEvent[] = [];
  const agent = createAgent({
    harnesses: { pi: { auth: { provider: 'fal', apiKey: env.AGENT_LIVE_FAL_KEY } } },
    eventLog: [onEvent((event) => events.push(event))],
  });
  const job = await agent.image({
    input: { prompt: asked.prompt, images: [bytesOf(asked.image)], size: asked.size },
    model: asked.model,
  });
  return { id: job.id, meta: job.meta, events };
}

async function collect(asked: CollectAsked, env: Env): Promise<CollectAnswered> {
  const agent = createAgent({
    harnesses: { pi: { auth: { provider: 'fal', apiKey: env.AGENT_LIVE_FAL_KEY } } },
  });
  const state = await agent.image.get(asked.id).wait();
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
      return { bytes: data.length, head };
    }),
  );
  return { status: state.status, cost: state.cost, files };
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const path = new URL(request.url).pathname;
    if (path === '/submit')
      return Response.json(await submit((await request.json()) as SubmitAsked, env));
    if (path === '/collect')
      return Response.json(await collect((await request.json()) as CollectAsked, env));
    return new Response('not found', { status: 404 });
  },
};
