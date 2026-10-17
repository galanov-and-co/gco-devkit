// A Pi run through the edge build inside `workerd`, its fal requests answered from the recording of the live file
// round trip (tests/contract/recordings/pi/file-roundtrip.json) by the outbound service (tests/workers/outbound.ts):
// the model's `write` and `read` calls work on the Worker's own files under `/tmp/agent/<runId>/`.
import {
  builtin,
  createAgent,
  imageTools,
  onEvent,
  type LogEvent,
  type Run,
  type RunStreamEvent,
} from '@galanov-and-co/agent';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { pi } from '@galanov-and-co/agent-pi';

import { decoysIn, HOST_DECOYS } from './decoys.js';
import type { OutboundLog } from './outbound.js';
import recording from '../contract/recordings/pi/file-roundtrip.json' with { type: 'json' };

const KEY = 'the-passed-key';
const MODEL = { harness: 'pi', id: 'openai/gpt-5-nano' } as const;
const NONCE = 'FALCON-CORAL';
const PROMPT = [
  'Follow these steps exactly, one tool call at a time.',
  `1. Call the write tool once to create the file out.txt (that relative path) holding exactly the text ${NONCE}.`,
  '2. Call the read tool once on out.txt (that relative path).',
  '3. Answer with the text the read tool returned as nonce.',
].join('\n');
const OUTPUT = {
  type: 'object',
  properties: { nonce: { type: 'string' } },
  required: ['nonce'],
  additionalProperties: false,
};

interface ChatBody {
  readonly tools?: readonly { readonly function: { readonly name: string } }[];
  readonly messages: readonly { readonly role: string; readonly content?: unknown }[];
}

async function load(frames: readonly unknown[]): Promise<void> {
  const response = await fetch('https://replay.test/load', {
    method: 'POST',
    body: JSON.stringify(frames),
  });
  expect(await response.json()).toEqual({ loaded: frames.length });
}

async function log(): Promise<OutboundLog> {
  return (await (await fetch('https://replay.test/log')).json()) as OutboundLog;
}

const UUID_V7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
/** The affinity id of each conversation the cases started, in order. */
const affinity: string[] = [];

/** The most round trips to the outbound service a wait takes: each is a real exchange, none a sleep. */
const ROUND_TRIPS = 2000;

/**
 * Waits for `settled` to say so, one round trip to the outbound service at a time. When it never does, the failure
 * says what did not happen, and shows the run's events and the outbound service's log.
 */
async function until(
  what: string,
  events: readonly RunStreamEvent[],
  settled: (seen: OutboundLog) => boolean,
): Promise<void> {
  let seen = await log();
  for (let trips = 0; !settled(seen); trips++) {
    if (trips === ROUND_TRIPS)
      throw new Error(
        `${what}: not after ${String(ROUND_TRIPS)} round trips. The run's events: ${JSON.stringify(
          events.map((event) => event.type),
        )}. The outbound service saw: ${JSON.stringify(seen)}`,
      );
    seen = await log();
  }
}

const agent = (): ReturnType<typeof createAgent> =>
  createAgent({
    harnesses: { pi: pi({ auth: { provider: 'fal', apiKey: KEY } }) },
    tools: [builtin('all')],
  });

describe('a Pi run in workerd, replayed', () => {
  it('writes /tmp/agent/<runId>/out.txt, reads it back and answers with the recording’s nonce', async () => {
    await load(recording.frames);
    const run = agent().run({ input: PROMPT, model: MODEL, output: OUTPUT, tooling: 'builtin' });
    const events: RunStreamEvent[] = [];
    for await (const event of run) events.push(event);

    expect(events.at(-1)).toMatchObject({ type: 'done', output: { nonce: NONCE } });
    expect(readFileSync(`/tmp/agent/${run.runId}/out.txt`, 'utf8')).toBe(NONCE);

    const { requests, unplayed } = await log();
    expect(unplayed).toBe(0);
    expect(requests.map((request) => `${request.method} ${request.url}`)).toEqual(
      Array.from(
        { length: 3 },
        () => 'POST https://fal.run/openrouter/router/openai/v1/chat/completions',
      ),
    );
    const bodies = requests.map((request) => request.body as ChatBody);
    // The edge build's `all` level: no `bash`.
    for (const body of bodies)
      expect(body.tools?.map((tool) => tool.function.name)).toEqual(['read', 'write', 'edit']);
    // The read tool's result, as the third request carried it back: the text the write tool put in the file.
    const results = bodies[2]!.messages.filter((message) => message.role === 'tool');
    expect(results).toHaveLength(2);
    expect(JSON.stringify(results[1]!.content)).toContain(NONCE);

    // What left the Worker: the adapter's four headers with its own values, the one fal's declaration fixes, and what `workerd`'s `fetch` adds.
    // `cf-worker`, `content-length` and `host` are the runtime's; none is a credential or a setting of the host's.
    for (const request of requests) {
      expect(Object.keys(request.headers).sort()).toEqual([
        'accept',
        'authorization',
        'cf-worker',
        'content-length',
        'content-type',
        'host',
        'x-app-fal-disable-fallback',
        'x-session-id',
      ]);
      expect(request.headers).toMatchObject({
        accept: 'application/json',
        authorization: `Key ${KEY}`,
        'content-type': 'application/json',
      });
    }
    // Pi's affinity header: one id for the conversation, a UUIDv7 as Pi makes it (`pi-durable`
    // `dist/harness/provider.js` l.10), the same on every request of the run. Pi keeps it in its own store; the run
    // names the session by another id, so the value has nothing here to be compared with but itself.
    const ids = requests.map((request) => request.headers['x-session-id']);
    expect(ids[0]).toMatch(UUID_V7);
    expect(ids).toEqual([ids[0], ids[0], ids[0]]);
    affinity.push(ids[0]!);

    // The host's variables were the Worker's to read, and none reached a request.
    for (const [name, value] of Object.entries(HOST_DECOYS)) expect(process.env[name]).toBe(value);
    expect(decoysIn(JSON.stringify(requests))).toEqual([]);
  });

  it('stop() ends a run whose request is in flight', async () => {
    await load([
      {
        request: {
          method: 'POST',
          path: '/chat/completions',
          headers: {},
          body: { messages: [{ role: 'user', content: 'hold' }] },
        },
        response: { status: 200, body: '', complete: false },
      },
    ]);
    const run = agent().run({ input: 'hold', model: MODEL, tooling: 'none' });
    const events: RunStreamEvent[] = [];
    let ended = false;
    const read = (async () => {
      for await (const event of run) events.push(event);
      ended = true;
    })();
    // The request is at the outbound service, which answers nothing: the turn is waiting on it.
    await until(
      'the run’s request did not reach the outbound service',
      events,
      (seen) => seen.requests.length >= 1 || ended,
    );
    expect(ended, 'the run ended before stop()').toBe(false);
    let stopped = false;
    const stopping = (async () => {
      await run.stop();
      stopped = true;
    })();
    await until('stop() did not resolve', events, () => stopped);
    await until('the run’s events did not end after stop()', events, () => ended);
    await Promise.all([stopping, read]);
    expect(events.at(-1)).toMatchObject({ type: 'error', kind: 'aborted' });
    expect(events.filter((event) => event.type === 'turn.finished')).toMatchObject([
      { outcome: 'aborted' },
    ]);
    expect(events.filter((event) => event.type === 'run.stopped')).toMatchObject([
      { outcome: 'stopped' },
    ]);
    const { requests } = await log();
    expect(requests).toHaveLength(1);
    // Another conversation, another affinity id.
    const id = requests[0]!.headers['x-session-id']!;
    expect(id).toMatch(UUID_V7);
    expect(affinity).toHaveLength(1);
    expect(affinity).not.toContain(id);
  });
});

describe('image_create in workerd, the run ended beside its reference’s read', () => {
  const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const chunk = (delta: object, finish: string | null): string =>
    `data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
  /** A reply in which the model calls `image_create` with one reference, by its path in the run folder. */
  const calling = {
    request: {
      method: 'POST',
      path: '/chat/completions',
      headers: {},
      body: { messages: [{ role: 'user', content: 'draw' }] },
    },
    response: {
      status: 200,
      body: [
        chunk(
          {
            role: 'assistant',
            content: null,
            tool_calls: [
              {
                index: 0,
                id: 'call_1',
                type: 'function',
                function: {
                  name: 'image_create',
                  arguments: JSON.stringify({ prompt: 'p', images: ['reference.png'] }),
                },
              },
            ],
          },
          null,
        ),
        chunk({ role: 'assistant', content: '' }, 'tool_calls'),
        'data: [DONE]\n\n',
      ].join(''),
    },
  };
  afterEach(() => vi.unstubAllGlobals());

  it.each([0, 1, 2, 3, 4, 5, 6])(
    'an onEvent sink that calls run.kill() %i awaits after tool.calling: no submit is sent once it has',
    async (awaits) => {
      await load([calling]);
      const runId = globalThis.crypto.randomUUID();
      mkdirSync(`/tmp/agent/${runId}`, { recursive: true });
      writeFileSync(`/tmp/agent/${runId}/reference.png`, PNG);
      // The submits counted at the call, which is where the provider looks `fetch` up.
      const real = globalThis.fetch;
      let submits = 0;
      vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => {
        const url =
          typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        if (url.startsWith('https://queue.fal.run/')) submits += 1;
        return real(input, init);
      });
      let before = -1;
      const handle: { run?: Run } = {};
      const logged: LogEvent[] = [];
      const guard = async (event: LogEvent): Promise<void> => {
        logged.push(event);
        if (event.type !== 'tool.calling') return;
        for (let turn = 0; turn < awaits; turn++) await Promise.resolve();
        before = submits;
        void handle.run!.kill();
      };
      const made = createAgent({
        harnesses: { pi: pi({ auth: { provider: 'fal', apiKey: KEY } }) },
        tools: [imageTools],
        eventLog: [onEvent((event) => void guard(event))],
      });
      handle.run = made.run({ input: 'draw', model: MODEL, tooling: 'none', runId });
      const events: RunStreamEvent[] = [];
      for await (const event of handle.run) events.push(event);
      // Anything the run left is sent by the time the outbound service has answered again.
      const { requests } = await log();
      expect(before, JSON.stringify(logged.map((event) => event.type))).toBeGreaterThanOrEqual(0);
      expect(submits).toBe(before);
      expect(
        requests.filter((request) => request.url.startsWith('https://queue.fal.run/')),
      ).toHaveLength(before);
      expect(logged.at(-1)).toMatchObject({ type: 'run.stopped', outcome: 'killed' });
    },
  );
});
