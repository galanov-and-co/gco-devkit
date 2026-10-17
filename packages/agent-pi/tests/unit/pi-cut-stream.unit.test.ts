// G1 and the first-byte bound (D17 R3 (3)). A response stream cut mid-answer is `transient`, by either error it
// gives against fal over TLS (package-measurements.md §4): `terminated` through an HTTP/1.1 tunnel, `Stream ended
// without finish_reason` on a direct HTTP/2 connection. A model request with no first byte within `firstByteMs` is
// ended as `transient` too. The core sends either turn again, up to `RETRIES` times.
import { describe, expect, it } from 'vitest';

import { defaults, RETRIES } from '../../../agent/src/declarations/defaults.js';
import type { LogEvent } from '../../../agent/src/events.js';
import { classifyError } from '../../src/errors.js';
import {
  answer,
  chatFetch,
  chunk,
  cutAfter,
  type ChatAnswer,
  type ChatFetch,
} from '../fake/chat-fetch.js';
import { mockAgent, openPi, PI } from '../fake/pi-mock.js';

const USAGE = { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15, cost: 0.000152 };
const HANG: ChatAnswer = { kind: 'hang' };
const BOUND_MS = 30;

interface Final {
  readonly type: string;
  readonly text?: string;
  readonly kind?: string;
  readonly message?: string;
  readonly attempts?: readonly unknown[];
}

async function run(fetch: typeof globalThis.fetch, firstByteMs?: number) {
  const { agent, logged } = mockAgent({
    open: openPi,
    fetch,
    ...(firstByteMs === undefined ? {} : { firstByteMs }),
  });
  let last: unknown;
  for await (const event of agent.run({ input: 'count to three', model: PI, tooling: 'none' }))
    last = event;
  const turns = logged.filter(
    (event): event is Extract<LogEvent, { type: 'turn.finished' }> =>
      event.type === 'turn.finished',
  );
  return { last: last as Final, turns };
}

const scripted = async (chat: ChatFetch, firstByteMs?: number) => ({
  ...(await run(chat.fetch, firstByteMs)),
  calls: chat.calls.length,
});

describe('a cut response stream (G1)', () => {
  it.each(['terminated', 'terminated: other side closed'])(
    'Pi’s string for it, %j, is transient',
    (detail) => {
      expect(classifyError(detail)).toMatchObject({ kind: 'transient', message: detail });
    },
  );

  it('a word that only holds it is not', () => {
    expect(classifyError('the job was terminated by its owner').kind).toBe('unknown');
  });

  it('the turn is sent again, and the run ends with the second answer', async () => {
    const { last, turns, calls } = await scripted(
      chatFetch(cutAfter('one, two'), answer('one, two, three', USAGE)),
    );
    expect(last).toMatchObject({ type: 'done', text: 'one, two, three' });
    expect(calls).toBe(2);
    expect(turns.map((turn) => turn.outcome)).toEqual(['error', 'done']);
    expect(turns[0]).toMatchObject({ error: { kind: 'transient', message: 'terminated' } });
  });

  it('a stream that ends with no finish reason is sent again too', async () => {
    const ended: ChatAnswer = {
      kind: 'stream',
      chunks: [chunk({ role: 'assistant', content: 'one' }, null)],
    };
    const { last, calls } = await scripted(chatFetch(ended, answer('one, two, three', USAGE)));
    expect(last).toMatchObject({ type: 'done', text: 'one, two, three' });
    expect(calls).toBe(2);
  });

  it('is sent RETRIES times more and no further: four requests, then a transient error', async () => {
    const { last, turns, calls } = await scripted(
      chatFetch(cutAfter('a'), cutAfter('b'), cutAfter('c'), cutAfter('d'), answer('late', USAGE)),
    );
    expect(RETRIES).toBe(3);
    expect(calls).toBe(1 + RETRIES);
    expect(last).toMatchObject({ type: 'error', kind: 'transient', message: 'terminated' });
    expect(turns.map((turn) => turn.outcome)).toEqual(['error', 'error', 'error', 'error']);
  });
});

describe('a model request with no first byte (D17 R3 (3))', () => {
  it('the default bound is five minutes, above the 148,449 ms M1 (a) took to its response status', () => {
    expect(defaults.firstByteMs).toBe(300_000);
    expect(defaults.firstByteMs).toBeGreaterThan(148_449);
  });

  it('is ended as transient at the bound, and the turn is sent again', async () => {
    const { last, turns, calls } = await scripted(chatFetch(HANG, answer('here', USAGE)), BOUND_MS);
    expect(last).toMatchObject({ type: 'done', text: 'here' });
    expect(calls).toBe(2);
    expect(turns[0]).toMatchObject({
      outcome: 'error',
      error: { kind: 'transient', message: 'the model request got no first byte in 0.03 s' },
    });
  });

  it('counts as sent: the ended request carries an estimate from its input', async () => {
    const { turns } = await scripted(chatFetch(HANG, answer('here', USAGE)), BOUND_MS);
    expect(turns[0]!.cost).toMatchObject({ source: 'estimated' });
    expect(turns[0]!.cost?.usd).toBeGreaterThan(0);
  });

  it('is sent RETRIES times more and no further', async () => {
    const { last, calls } = await scripted(chatFetch(HANG, HANG, HANG, HANG, HANG), BOUND_MS);
    expect(calls).toBe(1 + RETRIES);
    expect(last).toMatchObject({
      type: 'error',
      kind: 'transient',
      message: 'the model request got no first byte in 0.03 s',
    });
  });

  it('bounds the wait for the response, not the answer: a stream slower than the bound runs to its end', async () => {
    const encoder = new TextEncoder();
    const frame = (each: object): Uint8Array => encoder.encode(`data: ${JSON.stringify(each)}\n\n`);
    let calls = 0;
    const slow: typeof fetch = () => {
      calls += 1;
      const body = new ReadableStream<Uint8Array>({
        async start(controller) {
          controller.enqueue(frame(chunk({ role: 'assistant', content: 'slow' }, null)));
          await new Promise((resolve) => setTimeout(resolve, BOUND_MS * 4));
          controller.enqueue(frame(chunk({}, 'stop', USAGE)));
          controller.enqueue(encoder.encode('data: [DONE]\n\n'));
          controller.close();
        },
      });
      return Promise.resolve(
        new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } }),
      );
    };
    const { last } = await run(slow, BOUND_MS);
    expect(last).toMatchObject({ type: 'done', text: 'slow' });
    expect(calls).toBe(1);
  });

  it('a run its caller stops while a request waits ends aborted, not transient', async () => {
    const chat = chatFetch(HANG);
    const { agent } = mockAgent({ open: openPi, fetch: chat.fetch, firstByteMs: 5_000 });
    const running = agent.run({ input: 'count to three', model: PI, tooling: 'none' });
    let last: unknown;
    const read = (async () => {
      for await (const event of running) last = event;
    })();
    await new Promise((resolve) => setTimeout(resolve, 50));
    await running.stop();
    await read;
    expect(last).toMatchObject({ type: 'error', kind: 'aborted' });
    expect(chat.calls).toHaveLength(1);
  });
});
