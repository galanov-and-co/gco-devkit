/**
 * The live edge-media case's Worker, two requests on the key its binding holds. `/submit` runs `image()` with the
 * package, kills the run at `job.submitted` and answers with every event the `onEvent` sink received. `/collect`
 * uses no package code: it reads the status and response URLs it is given with a plain `fetch` and downloads the
 * outputs, which is what a Worker does today with the URLs a `job.submitted` logged (the package collects at the
 * edge only with a log source it does not have yet).
 */
import { createAgent, onEvent, type LogEvent, type RunStreamEvent } from '@galanov-and-co/agent';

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
  readonly runId: string;
  /** Every event the `onEvent` sink received, in order. */
  readonly events: readonly LogEvent[];
  /** The stream's final event. */
  readonly final: RunStreamEvent | undefined;
}

export interface CollectAsked {
  readonly statusUrl: string;
  readonly responseUrl: string;
}

export interface CollectAnswered {
  readonly statuses: readonly string[];
  readonly resultStatus: number;
  readonly billableUnits: string | null;
  /** Each output: its size, and its first eight bytes in hex. */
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
  const run = agent.image({
    input: { prompt: asked.prompt, images: [bytesOf(asked.image)], size: asked.size },
    model: asked.model,
  });
  let final: RunStreamEvent | undefined;
  for await (const event of run) {
    final = event;
    if (event.type === 'job.submitted') void run.kill();
  }
  return { runId: run.runId, events, final };
}

async function collect(asked: CollectAsked, env: Env): Promise<CollectAnswered> {
  const headers = { Authorization: `Key ${env.AGENT_LIVE_FAL_KEY}`, Accept: 'application/json' };
  const statuses: string[] = [];
  for (let read = 0; read < 240; read++) {
    const reply = await fetch(asked.statusUrl, { headers });
    const status = ((await reply.json()) as { status?: string }).status ?? `HTTP ${reply.status}`;
    statuses.push(status);
    if (status === 'COMPLETED') break;
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  const result = await fetch(asked.responseUrl, { headers });
  const body = (await result.json()) as { images?: { url: string }[] };
  const files = await Promise.all(
    (body.images ?? []).map(async (image) => {
      const data = new Uint8Array(await (await fetch(image.url)).arrayBuffer());
      const head = [...data.slice(0, 8)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
      return { bytes: data.length, head };
    }),
  );
  return {
    statuses,
    resultStatus: result.status,
    billableUnits: result.headers.get('x-fal-billable-units'),
    files,
  };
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
