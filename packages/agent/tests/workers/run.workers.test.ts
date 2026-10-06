// A Pi run through the edge build inside `workerd`, its fal requests answered from the recording of the live file
// round trip (tests/contract/recordings/pi/file-roundtrip.json) by the outbound service (tests/workers/outbound.ts):
// the model's `write` and `read` calls work on the Worker's own files under `/tmp/agent/<runId>/`.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import type { OutboundLog } from './outbound.js';
import { builtin, createAgent, type RunStreamEvent } from '../../src/edge.js';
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

const agent = (): ReturnType<typeof createAgent> =>
  createAgent({
    harnesses: { pi: { auth: { provider: 'fal', apiKey: KEY } } },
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

    // What left the Worker: the adapter's four headers with its own values, and what `workerd`'s `fetch` adds.
    // `cf-worker`, `content-length` and `host` are the runtime's; none is a credential or a setting of the host's.
    for (const request of requests) {
      expect(Object.keys(request.headers).sort()).toEqual([
        'accept',
        'authorization',
        'cf-worker',
        'content-length',
        'content-type',
        'host',
        'x-session-id',
      ]);
      expect(request.headers).toMatchObject({
        accept: 'application/json',
        authorization: `Key ${KEY}`,
        'content-type': 'application/json',
      });
      expect(request.headers['x-session-id']).toMatch(/^[0-9a-f-]{36}$/);
    }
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
    const read = (async () => {
      for await (const event of run) events.push(event);
    })();
    // Until the request is at the outbound service: it answers nothing, so the turn is waiting on it.
    while ((await log()).requests.length < 1)
      await new Promise((resolve) => setTimeout(resolve, 5));
    await run.stop();
    await read;
    expect(events.at(-1)).toMatchObject({ type: 'error', kind: 'aborted' });
    expect(events.filter((event) => event.type === 'turn.finished')).toMatchObject([
      { outcome: 'aborted' },
    ]);
    expect(events.filter((event) => event.type === 'run.stopped')).toMatchObject([
      { outcome: 'stopped' },
    ]);
    expect((await log()).requests).toHaveLength(1);
  });
});
