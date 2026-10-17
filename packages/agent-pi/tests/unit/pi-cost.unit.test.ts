// Decision 22 by D17's path: what each paid Pi attempt costs. The provider's own figure when its stream states one
// (`reported`), else an estimate at the provider's prices (`estimated`); a failed attempt that was sent and cut
// before any figure, from the input tokens of the request the adapter built; `unknown` where neither can be had. A
// run's total is the sum of every attempt. And the provider's fixed header on every chat request (D17 R3 (1)).
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { createAgentFrom, type RunInput } from '../../../agent/src/agent.js';
import type {
  Cost,
  HarnessEvent,
  HarnessInput,
  MediaAdapter,
  Registry,
  SessionSpec,
} from '../../../agent/src/contracts.js';
import { defaults } from '../../../agent/src/declarations/defaults.js';
import { pi } from '../../../agent/src/declarations/pi.js';
import { AgentError } from '../../../agent/src/errors.js';
import type { LogEvent } from '../../../agent/src/events.js';
import { serverInternals } from '../../../agent/src/host.server.js';
import { onEvent } from '../../../agent/src/log.js';
import { LISTED, PRICES } from '../../../agent/src/providers/fal/prices.js';
import { fal } from '../../../agent/src/providers/fal/provider.js';
import { filterTable } from '../../../agent/src/routing.js';
import { PIXEL } from '../../../agent/tests/fake/fal-queue.js';
import { createPiHarness } from '../../src/adapter.server.js';
import { pictureSize } from '../../src/picture-size.js';
import { vouched } from '../../src/provider.js';
import { inputTokens } from '../../src/tokens.js';
import {
  answer,
  chatFetch,
  chunk,
  cutAfter,
  type ChatAnswer,
  type ChatFetch,
} from '../fake/chat-fetch.js';
import { KEY, mockAgent, MODEL, openPi, PI, reading, specOf, table } from '../fake/pi-mock.js';

const USAGE = { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 };
/** fal's final usage chunk, as package-measurements.md §2 records it: the figure beside the counts. */
const STATED = { ...USAGE, cost: 0.000152 };
const SOL = 'openai/gpt-5.6-sol';
const NO_FALLBACK = 'x-app-fal-disable-fallback';
const LINK = 'https://pictures.example/p.png';

const price = (model: string) => {
  const found = PRICES[model];
  if (found === undefined) throw new Error(`no price for ${model}`);
  return found;
};
const perToken = (usdPerMillion: number): number => usdPerMillion / 1_000_000;

/** One Pi session on `input` over `chat`, run to its first turn's end or error. */
async function ended(
  chat: ChatFetch,
  input: HarnessInput = 'hello',
  spec: SessionSpec = specOf(),
): Promise<HarnessEvent> {
  const harness = createPiHarness({ open: openPi, fetch: chat.fetch })({ runId: 'r1' });
  const session = reading(harness.start(spec, input));
  await session.turns(1);
  await session.session.close();
  await session.ended;
  await harness.end?.();
  return session.events.at(-1)!;
}

const costOf = (event: HarnessEvent): Cost | undefined =>
  event.type === 'turnEnd' || event.type === 'error' ? event.cost : undefined;

describe('a turn that ended (decision 22)', () => {
  it('is reported at the provider’s own figure when its final usage chunk carries one', async () => {
    const event = await ended(chatFetch(answer('hi', STATED)));
    expect(event).toMatchObject({ type: 'turnEnd', text: 'hi' });
    expect(costOf(event)).toEqual({ usd: 0.000152, source: 'reported' });
  });

  it('is reported for a model with no price too', async () => {
    const event = await ended(
      chatFetch(answer('hi', STATED)),
      'hello',
      specOf({ model: 'vendor/unlisted' }),
    );
    expect(costOf(event)).toEqual({ usd: 0.000152, source: 'reported' });
  });

  it('is estimated at the provider’s prices when the stream states no figure', async () => {
    const event = await ended(chatFetch(answer('hi', USAGE)));
    const { input, output } = price(MODEL);
    expect(costOf(event)?.source).toBe('estimated');
    expect(costOf(event)?.usd).toBeCloseTo(10 * perToken(input) + 5 * perToken(output), 12);
  });

  it('estimates from the provider’s price file, not Pi’s catalog: 4 and 20 USD a million for gpt-5.6-sol', async () => {
    const event = await ended(chatFetch(answer('hi', USAGE)), 'hello', specOf({ model: SOL }));
    expect(costOf(event)?.source).toBe('estimated');
    expect(costOf(event)?.usd).toBeCloseTo(10 * 0.000004 + 5 * 0.00002, 12);
  });

  it('prices cache reads and cache writes at their own rates', async () => {
    const usage = {
      prompt_tokens: 3868,
      completion_tokens: 33,
      total_tokens: 3901,
      prompt_tokens_details: { cached_tokens: 1000, cache_write_tokens: 2865 },
    };
    const event = await ended(chatFetch(answer('hi', usage)), 'hello', specOf({ model: SOL }));
    // 3 plain input tokens, 1,000 read from the cache, 2,865 written to it.
    expect(costOf(event)?.usd).toBeCloseTo(
      3 * 0.000004 + 1000 * 0.0000004 + 2865 * 0.000005 + 33 * 0.00002,
      12,
    );
  });

  it('is unknown, never 0, for a model with no price when the stream states no figure', async () => {
    const event = await ended(
      chatFetch(answer('hi', USAGE)),
      'hello',
      specOf({ model: 'vendor/unlisted' }),
    );
    expect(event).toMatchObject({ type: 'turnEnd', usage: { input: 10, output: 5 } });
    expect(costOf(event)).toEqual({ source: 'unknown' });
  });

  it('is unknown when a cache rate the usage needs is not in the price file', async () => {
    const usage = { ...USAGE, prompt_tokens_details: { cached_tokens: 0, cache_write_tokens: 4 } };
    expect(price(MODEL).cacheWrite).toBeUndefined();
    expect(costOf(await ended(chatFetch(answer('hi', usage))))).toEqual({ source: 'unknown' });
  });
});

describe('an attempt that failed after its request was sent (decision 22)', () => {
  it('cut before any figure: estimated from the built request’s input tokens, output counted as zero', async () => {
    const chat = chatFetch(cutAfter('one, two'));
    const event = await ended(chat, 'count to three hundred');
    const tokens = inputTokens(chat.calls[0]!.body, { bytes: [], linked: false });
    expect(event.type).toBe('error');
    expect(tokens).toBeGreaterThan(0);
    expect(costOf(event)?.source).toBe('estimated');
    expect(costOf(event)?.usd).toBeCloseTo(tokens! * perToken(price(MODEL).input), 15);
  });

  it('cut after the provider stated a figure: reported', async () => {
    const stated: ChatAnswer = {
      kind: 'cut',
      chunks: [chunk({ role: 'assistant', content: 'hi' }, null, STATED)],
    };
    const event = await ended(chatFetch(stated));
    expect(event.type).toBe('error');
    expect(costOf(event)).toEqual({ usd: 0.000152, source: 'reported' });
  });

  it('answered with an error status: estimated from the input tokens', async () => {
    const chat = chatFetch({ kind: 'status', status: 500 });
    const event = await ended(chat);
    const tokens = inputTokens(chat.calls[0]!.body, { bytes: [], linked: false });
    expect(event).toMatchObject({ type: 'error', error: { kind: 'transient' } });
    expect(costOf(event)?.source).toBe('estimated');
    expect(costOf(event)?.usd).toBeCloseTo(tokens! * perToken(price(MODEL).input), 15);
  });

  it('carrying a picture given as bytes: its tokens are counted from its size', async () => {
    const chat = chatFetch(cutAfter('a'));
    const event = await ended(chat, [
      { type: 'text', text: 'look' },
      { type: 'image', mediaType: 'image/png', data: PIXEL },
    ]);
    const text = inputTokens(chat.calls[0]!.body, { bytes: [], linked: false })!;
    // The fixture is one pixel: one token.
    expect(costOf(event)?.source).toBe('estimated');
    expect(costOf(event)?.usd).toBeCloseTo((text + 1) * perToken(price(MODEL).input), 15);
  });

  it('carrying a picture given as a link: unknown, since a text-only count would understate it', async () => {
    const event = await ended(chatFetch(cutAfter('a')), [
      { type: 'text', text: 'look' },
      { type: 'image', data: new URL(LINK) },
    ]);
    expect(event.type).toBe('error');
    expect(costOf(event)).toBeUndefined();
  });

  it('on a model with no price: unknown', async () => {
    const event = await ended(
      chatFetch(cutAfter('a')),
      'hello',
      specOf({ model: 'vendor/unlisted' }),
    );
    expect(event.type).toBe('error');
    expect(costOf(event)).toBeUndefined();
  });

  it('a connection that was never made carries no cost: nothing was sent', async () => {
    const refused = Object.assign(new TypeError('fetch failed'), {
      cause: Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }),
    });
    const event = await ended(chatFetch({ kind: 'throw', error: refused }));
    expect(event).toMatchObject({ type: 'error', error: { kind: 'transient', sent: false } });
    expect(costOf(event)).toBeUndefined();
  });

  it.each([
    ['cut before any figure', cutAfter('one')],
    ['answered with an error status', { kind: 'status', status: 500 } as const],
    [
      'a connection failure that may have left',
      { kind: 'throw', error: new TypeError('fetch failed') } as const,
    ],
  ])('%s: the error does not say the request never left', async (_name, reply) => {
    const event = await ended(chatFetch(reply));
    expect(event.type).toBe('error');
    expect((event as { error: { sent?: false } }).error.sent).toBeUndefined();
  });

  it('with no figure (a linked picture, a model with no price): the error does not say it never left', async () => {
    const linked = await ended(chatFetch(cutAfter('a')), [
      { type: 'text', text: 'look' },
      { type: 'image', data: new URL(LINK) },
    ]);
    const unpriced = await ended(
      chatFetch(cutAfter('a')),
      'hello',
      specOf({ model: 'vendor/unlisted' }),
    );
    for (const event of [linked, unpriced])
      expect((event as { error: { sent?: false } }).error.sent).toBeUndefined();
  });
});

describe('a run’s total (decision 22)', () => {
  const finished = (logged: readonly LogEvent[]) =>
    logged.filter((event) => event.type === 'turn.finished');

  async function run(chat: ChatFetch, input: RunInput = 'hello') {
    const { agent, logged } = mockAgent({ open: openPi, fetch: chat.fetch });
    let last: unknown;
    for await (const event of agent.run({ input, model: PI, tooling: 'none' })) last = event;
    return { last: last as { type: string; cost?: Cost }, turns: finished(logged) };
  }

  it('one reported turn: the total is reported', async () => {
    const { last, turns } = await run(chatFetch(answer('hi', STATED)));
    expect(turns.map((turn) => turn.cost)).toEqual([{ usd: 0.000152, source: 'reported' }]);
    expect(last).toMatchObject({ type: 'done', cost: { usd: 0.000152, source: 'reported' } });
  });

  it('a retried call: each attempt’s turn carries its cost, and the total is their sum', async () => {
    const chat = chatFetch({ kind: 'status', status: 500 }, answer('hi', STATED));
    const { last, turns } = await run(chat);
    const failed = inputTokens(chat.calls[0]!.body, { bytes: [], linked: false })!;
    const first = failed * perToken(price(MODEL).input);
    expect(chat.calls).toHaveLength(2);
    expect(turns).toHaveLength(2);
    expect(turns[0]).toMatchObject({ outcome: 'error', retry: { n: 1 } });
    expect(turns[0]!.cost.source).toBe('estimated');
    expect(turns[0]!.cost.usd).toBeCloseTo(first, 15);
    expect(turns[1]!.cost).toEqual({ usd: 0.000152, source: 'reported' });
    expect(last.type).toBe('done');
    // One estimated attempt makes the sum an estimate.
    expect(last.cost?.source).toBe('estimated');
    expect(last.cost?.usd).toBeCloseTo(first + 0.000152, 15);
  });

  const REFUSED = Object.assign(new TypeError('fetch failed'), {
    cause: Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }),
  });

  it('a refused connection, then an answer: the attempt that sent nothing is left out, and the total is the provider’s', async () => {
    const chat = chatFetch({ kind: 'throw', error: REFUSED }, answer('hi', STATED));
    const { last, turns } = await run(chat);
    expect(chat.calls).toHaveLength(2);
    expect(turns).toHaveLength(2);
    expect(turns[0]).toMatchObject({
      outcome: 'error',
      retry: { n: 1 },
      cost: { source: 'unknown' },
      error: { kind: 'transient', sent: false },
    });
    expect(turns[1]!.cost).toEqual({ usd: 0.000152, source: 'reported' });
    expect(last).toEqual(
      expect.objectContaining({ type: 'done', cost: { usd: 0.000152, source: 'reported' } }),
    );
  });

  it('a refused connection, a paid failure, then an answer: the total is the sum of the two that were sent', async () => {
    const chat = chatFetch(
      { kind: 'throw', error: REFUSED },
      { kind: 'status', status: 500 },
      answer('hi', STATED),
    );
    const { last, turns } = await run(chat);
    const failed = inputTokens(chat.calls[1]!.body, { bytes: [], linked: false })!;
    expect(turns.map((turn) => turn.cost.source)).toEqual(['unknown', 'estimated', 'reported']);
    expect(turns.map((turn) => turn.error?.sent)).toEqual([false, undefined, undefined]);
    expect(last.cost?.source).toBe('estimated');
    expect(last.cost?.usd).toBeCloseTo(failed * perToken(price(MODEL).input) + 0.000152, 15);
  });

  it('an upload that failed, then an answer: no model request left on the first attempt, and the total is the provider’s', async () => {
    const chat = chatFetch(answer('hi', STATED));
    let uploads = 0;
    const link = (): Promise<URL> => {
      uploads += 1;
      return uploads === 1
        ? Promise.reject(new AgentError('transient', 'fal gave no reply in 60 s', { sent: false }))
        : Promise.resolve(new URL('https://v3.fal.media/files/private/p.png?signature=s'));
    };
    const logged: LogEvent[] = [];
    const registry: Registry = {
      build: 'server',
      harnesses: [pi],
      providers: [fal],
      adapters: { pi: createPiHarness({ open: openPi, fetch: chat.fetch }) },
      media: { fal: () => ({ kinds: ['image'], link }) as unknown as MediaAdapter },
      table,
      routes: filterTable(table, [pi], 'server'),
    };
    const agent = createAgentFrom(
      registry,
      {
        harnesses: { pi: { auth: { provider: 'fal', apiKey: KEY } } },
        eventLog: [onEvent((event) => logged.push(event))],
      },
      { ...serverInternals(), retryDelaysMs: [0, 0, 0] },
    );
    let last: unknown;
    for await (const event of agent.run({
      input: [{ type: 'image', mediaType: 'image/png', data: PIXEL }],
      model: PI,
      tooling: 'none',
    }))
      last = event;
    const turns = finished(logged);
    expect(uploads).toBe(2);
    expect(chat.calls).toHaveLength(1);
    expect(turns[0]).toMatchObject({
      outcome: 'error',
      retry: { n: 1 },
      cost: { source: 'unknown' },
      error: { kind: 'transient', message: 'fal gave no reply in 60 s', sent: false },
    });
    expect(last).toEqual(
      expect.objectContaining({ type: 'done', cost: { usd: 0.000152, source: 'reported' } }),
    );
  });

  it('an attempt with no figure makes the total unknown', async () => {
    const chat = chatFetch({ kind: 'status', status: 500 }, answer('hi', STATED));
    const { last, turns } = await run(chat, [
      { type: 'text', text: 'look' },
      { type: 'image', data: new URL(LINK) },
    ]);
    expect(turns.map((turn) => turn.cost.source)).toEqual(['unknown', 'reported']);
    expect(last).toMatchObject({ type: 'done', cost: { source: 'unknown' } });
  });
});

describe('the provider’s fixed header (D17 R3 (1))', () => {
  it('every chat request carries x-app-fal-disable-fallback: 1, a retry’s included', async () => {
    const chat = chatFetch({ kind: 'status', status: 500 }, answer('hi', STATED));
    const { agent } = mockAgent({ open: openPi, fetch: chat.fetch });
    for await (const event of agent.run({ input: 'hello', model: PI, tooling: 'none' })) void event;
    expect(chat.calls).toHaveLength(2);
    for (const call of chat.calls) {
      expect(call.headers[NO_FALLBACK]).toBe('1');
      expect(call.headers['authorization']).toBe(`Key ${KEY}`);
    }
  });

  it('the declaration names it, so the harness holds no provider fact', () => {
    expect(fal.text.headers).toEqual({ [NO_FALLBACK]: '1' });
  });

  it('vouched sets it to the declared value, whatever the request named for it', async () => {
    const seen: Record<string, string>[] = [];
    const inner: typeof fetch = (_input, init) => {
      seen.push(Object.fromEntries(new Headers(init?.headers).entries()));
      return Promise.resolve(new Response('{}'));
    };
    await vouched(inner, { fixed: { [NO_FALLBACK]: '1' } })('https://endpoint.invalid/v1', {
      method: 'POST',
      headers: { [NO_FALLBACK]: '0', 'x-other': 'host' },
      body: '{}',
    });
    expect(seen).toEqual([{ accept: 'application/json', [NO_FALLBACK]: '1' }]);
  });

  it('an endpoint that declares none sends none', async () => {
    const chat = chatFetch(answer('hi', STATED));
    const bare = { ...fal.text, headers: undefined };
    await ended(
      chat,
      'hello',
      specOf({ access: { kind: 'apiKey', provider: 'fal', apiKey: KEY, endpoint: bare } }),
    );
    expect(Object.keys(chat.calls[0]!.headers)).not.toContain(NO_FALLBACK);
  });
});

describe('the token counter', () => {
  const NONE = { bytes: [], linked: false };

  it('counts the characters of the messages’ JSON at charsPerToken, rounded up', () => {
    const messages = [{ role: 'user', content: 'abcd'.repeat(100) }];
    expect(JSON.stringify(messages)).toHaveLength(430);
    expect(inputTokens({ messages }, NONE)).toBe(Math.ceil(430 / defaults.charsPerToken));
  });

  it('counts the tools and the response format the request carries', () => {
    const messages = [{ role: 'user', content: 'hi' }];
    const tools = [{ type: 'function', function: { name: 'lookup', parameters: {} } }];
    const response_format = { type: 'json_schema', json_schema: { name: 'output' } };
    const chars =
      JSON.stringify(messages).length +
      JSON.stringify(tools).length +
      JSON.stringify(response_format).length;
    expect(inputTokens({ messages, tools, response_format }, NONE)).toBe(Math.ceil(chars / 4));
  });

  it('leaves a picture’s link or data out of the text count', () => {
    const text = [{ role: 'user', content: [{ type: 'text', text: 'look' }] }];
    const pictured = [
      {
        role: 'user',
        content: [
          { type: 'text', text: 'look' },
          { type: 'image_url', image_url: { url: `data:image/png;base64,${'A'.repeat(4000)}` } },
        ],
      },
    ];
    expect(inputTokens({ messages: pictured }, NONE)).toBe(inputTokens({ messages: text }, NONE));
  });

  it('counts a picture given as bytes by its pixels, and is undefined for one it cannot size or a link', () => {
    const png = (width: number, height: number): Uint8Array => {
      const bytes = new Uint8Array(24);
      bytes.set([
        0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52,
      ]);
      new DataView(bytes.buffer).setUint32(16, width);
      new DataView(bytes.buffer).setUint32(20, height);
      return bytes;
    };
    const messages = [{ role: 'user', content: 'hi' }];
    const text = inputTokens({ messages }, NONE)!;
    const picture = (data: Uint8Array) =>
      ({ kind: 'bytes', mediaType: 'image/png', data, base64: '' }) as const;
    // The one picture measured, 1344 × 2240: 4,015 tokens at 750 pixels a token.
    expect(defaults.picturePixelsPerToken).toBe(750);
    expect(inputTokens({ messages }, { bytes: [picture(png(1344, 2240))], linked: false })).toBe(
      text + Math.ceil((1344 * 2240) / 750),
    );
    expect(
      inputTokens({ messages }, { bytes: [picture(new Uint8Array([1, 2, 3]))], linked: false }),
    ).toBeUndefined();
    expect(inputTokens({ messages }, { bytes: [], linked: true })).toBeUndefined();
  });

  it('is undefined for a payload with no messages', () => {
    expect(inputTokens({}, NONE)).toBeUndefined();
    expect(inputTokens(null, NONE)).toBeUndefined();
  });
});

describe('a picture’s size from its first bytes', () => {
  const bytes = (...parts: (number[] | string)[]): Uint8Array =>
    new Uint8Array(
      parts.flatMap((part) =>
        typeof part === 'string' ? [...part].map((char) => char.charCodeAt(0)) : part,
      ),
    );

  it('reads a PNG', () => {
    expect(pictureSize(PIXEL)).toEqual({ width: 1, height: 1 });
  });

  it('reads a GIF', () => {
    expect(pictureSize(bytes('GIF89a', [0x40, 0x01, 0xf0, 0x00]))).toEqual({
      width: 320,
      height: 240,
    });
  });

  it('reads a JPEG, past the segments before its frame header', () => {
    const jpeg = bytes(
      [0xff, 0xd8],
      [0xff, 0xe0, 0x00, 0x04, 0x00, 0x00],
      [0xff, 0xc2, 0x00, 0x11, 0x08, 0x08, 0xc0, 0x05, 0x40],
    );
    expect(pictureSize(jpeg)).toEqual({ width: 1344, height: 2240 });
  });

  it('reads a WebP of each of its three forms', () => {
    const riff = (form: string, ...rest: number[][]): Uint8Array =>
      bytes('RIFF', [0, 0, 0, 0], 'WEBP', form, [0, 0, 0, 0], ...rest);
    // Extended: 24-bit width and height, each stored less one.
    expect(pictureSize(riff('VP8X', [0, 0, 0, 0], [0x3f, 0x05, 0x00], [0xbf, 0x08, 0x00]))).toEqual(
      { width: 1344, height: 2240 },
    );
    // Lossy: after the frame tag and start code, 14-bit width and height.
    expect(
      pictureSize(riff('VP8 ', [0, 0, 0], [0x9d, 0x01, 0x2a], [0x40, 0x05], [0xc0, 0x08])),
    ).toEqual({ width: 1344, height: 2240 });
    // Lossless: after the signature byte, 14-bit width and height, each stored less one.
    const packed = (1344 - 1) | ((2240 - 1) << 14);
    expect(
      pictureSize(
        riff(
          'VP8L',
          [0x2f],
          [packed & 0xff, (packed >> 8) & 0xff, (packed >> 16) & 0xff, (packed >> 24) & 0xff],
        ),
      ),
    ).toEqual({ width: 1344, height: 2240 });
  });

  it.each([
    ['too few bytes', new Uint8Array([0x89, 0x50])],
    ['no known signature', new Uint8Array(64).fill(7)],
    ['a JPEG with no frame header', new Uint8Array([0xff, 0xd8, 0xff, 0xd9])],
    ['a size of zero', new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0, 0, 0, 0])],
  ])('is undefined for %s', (_name, data) => {
    expect(pictureSize(data)).toBeUndefined();
  });
});

describe('the price file', () => {
  const DAY = /^\d{4}-\d{2}-\d{2}$/;
  const RATES = ['input', 'output', 'cacheRead', 'cacheWrite'] as const;

  it('names each model’s listed price with its OpenRouter source and the date it was read', () => {
    expect(Object.keys(LISTED)).toEqual(expect.arrayContaining([MODEL, SOL]));
    for (const [model, entry] of Object.entries(LISTED)) {
      expect(model).toMatch(/^[a-z0-9-]+\/[a-z0-9.-]+$/);
      expect(entry.listed.input).toBeGreaterThan(0);
      expect(entry.listed.output).toBeGreaterThan(0);
      expect(entry.source).toBe(`https://openrouter.ai/${model}`);
      expect(entry.read).toMatch(DAY);
    }
  });

  it('gives a correction its factor, the day fal’s figures were read and the calls that are its evidence', () => {
    const corrected = Object.values(LISTED).flatMap((entry) => entry.correction ?? []);
    expect(corrected.length).toBeGreaterThan(0);
    for (const correction of corrected) {
      expect(correction.factor).toBeGreaterThan(0);
      expect(correction.factor).not.toBe(1);
      expect(correction.read).toMatch(DAY);
      // The calls themselves, with counts and figures, never a pointer into a dated plan folder.
      expect(correction.evidence).toMatch(/\d+ output tokens at \d\.\d+ USD/);
      expect(correction.evidence).not.toMatch(/planning\//);
    }
  });

  it('prices a model at its listed rates times its correction’s factor, and at the listed rates without one', () => {
    expect(Object.keys(PRICES)).toEqual(Object.keys(LISTED));
    for (const [model, entry] of Object.entries(LISTED)) {
      const factor = entry.correction?.factor ?? 1;
      for (const rate of RATES) {
        const listed = entry.listed[rate];
        if (listed === undefined) expect(price(model)[rate]).toBeUndefined();
        else expect(price(model)[rate]).toBeCloseTo(listed * factor, 12);
      }
    }
    expect(price(MODEL)).toEqual({ input: 0.05, output: 0.4, cacheRead: 0.005 });
    expect(price(SOL)).toEqual({ input: 4, output: 20, cacheRead: 0.4, cacheWrite: 5 });
  });

  it('gives the figures fal stated in the recorded gpt-5-nano replies', () => {
    const kept = fileURLToPath(new URL('../contract/recordings/pi/', import.meta.url));
    const figure =
      /prompt_tokens\\":(\d+),\\"completion_tokens\\":(\d+),\\"total_tokens\\":\d+,\\"cost\\":([\d.]+)/g;
    const figures = readdirSync(kept)
      .filter((name) => name.endsWith('.json'))
      .flatMap((name) => [...readFileSync(`${kept}${name}`, 'utf8').matchAll(figure)]);
    expect(figures.length).toBeGreaterThan(0);
    const { input, output } = price(MODEL);
    for (const [, prompt, completion, cost] of figures) {
      expect(Number(cost)).toBeCloseTo(
        (Number(prompt) * input + Number(completion) * output) / 1e6,
        12,
      );
    }
  });

  it('gives the figures fal stated for the gpt-5.6-sol calls its correction records', () => {
    const { input, output, cacheRead, cacheWrite } = price(SOL);
    const usd = (plain: number, cached: { read?: number; written?: number }, out: number): number =>
      (plain * input +
        (cached.read ?? 0) * cacheRead! +
        (cached.written ?? 0) * cacheWrite! +
        out * output) /
      1e6;
    expect(usd(532, {}, 33)).toBeCloseTo(0.002788, 6);
    expect(usd(3, { written: 3865 }, 33)).toBeCloseTo(0.019997, 6);
    expect(usd(3, { read: 3865 }, 1069)).toBeCloseTo(0.022938, 6);
  });

  it('is the text endpoint’s price table in the provider’s declaration', () => {
    expect(fal.text.prices).toBe(PRICES);
  });
});
