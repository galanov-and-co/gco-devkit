// The wrapper's stream for one request always ends (provider.ts `attempted`): a throw while it reads Pi's stream, or
// while it settles the final message, becomes that request's `error` event, so Pi's turn ends instead of waiting on
// a stream nothing will close.
import type { AssistantMessage, AssistantMessageEvent } from '@earendil-works/pi-ai';
import { describe, expect, it, vi } from 'vitest';

import { fal } from '../../../agent/src/providers/fal/provider.js';
import { readRecord } from '../../src/attempt.js';
import { createPiModels } from '../../src/provider.js';
import { KEY } from '../fake/pi-mock.js';

type Sent = { fetch: typeof fetch } | undefined;

/** What Pi's API yields for the next request, given the options the wrapper sent it with. */
const script = vi.hoisted(() => ({
  next: undefined as ((options: Sent) => AsyncIterable<unknown>) | undefined,
}));

vi.mock('@earendil-works/pi-ai/api/lazy', async (original) => {
  const stream = (_model: unknown, _context: unknown, options: Sent) => script.next!(options);
  return { ...(await original<object>()), lazyApi: () => ({ stream, streamSimple: stream }) };
});

const access = { kind: 'apiKey', provider: 'fal', apiKey: KEY, endpoint: fal.text } as const;
const context = { messages: [{ role: 'user' as const, content: 'hi', timestamp: 0 }] };

const message = (): AssistantMessage =>
  ({
    role: 'assistant',
    content: [],
    api: 'openai-completions',
    provider: 'openrouter',
    model: 'openai/gpt-5-nano',
    usage: {
      input: 10,
      output: 5,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 15,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: 'stop',
    timestamp: 0,
  });

/** The request's events and final message, or `'never ended'` when the stream is still open after a second. */
async function read(): Promise<
  { events: AssistantMessageEvent[]; final: AssistantMessage } | 'never ended'
> {
  const made = createPiModels(() => Promise.resolve(new Response('{}', { status: 200 })));
  const ref = made.register(access, 'openai/gpt-5-nano');
  const stream = made.models.stream(made.models.getModel(ref.provider, ref.modelId)!, context);
  const events: AssistantMessageEvent[] = [];
  const whole = (async () => {
    for await (const event of stream) events.push(event);
    return { events, final: await stream.result() };
  })();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<'never ended'>((resolve) => {
    timer = setTimeout(() => resolve('never ended'), 1000);
  });
  try {
    return await Promise.race([whole, late]);
  } finally {
    clearTimeout(timer);
  }
}

const raise = (thrown: unknown): never => {
  throw thrown;
};

describe('the wrapper’s stream for one request', () => {
  it('passes Pi’s events on and ends', async () => {
    script.next = async function* () {
      await Promise.resolve();
      yield { type: 'done', reason: 'stop', message: message() };
    };
    const got = await read();
    expect(got).toMatchObject({ events: [{ type: 'done' }], final: { stopReason: 'stop' } });
  });

  it('ends with an error event when reading Pi’s stream throws before the request left', async () => {
    script.next = async function* () {
      await Promise.resolve();
      yield { type: 'start', partial: message() };
      throw new Error('the stream broke');
    };
    const got = await read();
    expect(got).not.toBe('never ended');
    if (got === 'never ended') return;
    expect(got.events.map((event) => event.type)).toEqual(['start', 'error']);
    expect(got.final).toMatchObject({ stopReason: 'error', errorMessage: 'the stream broke' });
    expect(got.final.usage.cost.total).toBe(0);
    // No request left: the record names no cost, as for any request that never left.
    expect(readRecord(got.final)).toEqual({});
  });

  it('ends with an error event of unknown cost when settling the final message of a sent request throws', async () => {
    script.next = async function* (options) {
      await options!.fetch('https://endpoint.invalid/v1/chat/completions', { method: 'POST' });
      // A final message with no usage: the wrapper cannot settle it.
      yield { type: 'done', reason: 'stop', message: { ...message(), usage: undefined } };
    };
    const got = await read();
    expect(got).not.toBe('never ended');
    if (got === 'never ended') return;
    expect(got.events.map((event) => event.type)).toEqual(['error']);
    expect(got.final.stopReason).toBe('error');
    expect(got.final.errorMessage).toMatch(/usage|undefined/);
    // The request left and what it cost cannot be told.
    expect(readRecord(got.final)).toEqual({ cost: { source: 'unknown' } });
  });

  it('ends with the error event when what was thrown is not an Error', async () => {
    script.next = async function* () {
      await Promise.resolve();
      yield raise('a bare string');
    };
    const got = await read();
    expect(got).toMatchObject({
      events: [{ type: 'error', reason: 'error' }],
      final: { stopReason: 'error', errorMessage: 'a bare string' },
    });
  });
});
