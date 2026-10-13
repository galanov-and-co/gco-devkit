// P6 (D16): a picture part of `run()`'s input is bytes or an `https` link, with an optional `detail`. On Pi, bytes go
// up by the provider's storage flow and reach the model as the link it gives, a link passes through, and `detail` is
// written into the part's `image_url.detail`; with no flow (a registry without the provider's media adapter), bytes
// stay inline. Claude and Codex pass a link through and refuse a part naming `detail`, `invalid`, `sent: false`.
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createAgentFrom } from '../../src/agent.js';
import type {
  HarnessInput,
  HarnessSession,
  MediaAdapter,
  Registry,
  SessionSpec,
} from '../../src/contracts.js';
import { AgentError } from '../../src/errors.js';
import { contentOf, createClaudeHarness } from '../../src/harnesses/claude/adapter.js';
import { createPiHarness } from '../../src/harnesses/pi/adapter.server.js';
import { pi } from '../../src/harnesses/pi/harness.js';
import { serverInternals } from '../../src/host.server.js';
import { fal } from '../../src/providers/fal/provider.js';
import { filterTable } from '../../src/routing.js';
import { answer, chatFetch, imagesOf, type ChatFetch } from '../fake/chat-fetch.js';
import { codexSpec, startCodex } from '../fake/codex-session.js';
import { PIXEL } from '../fake/fal-queue.js';
import { KEY, mockAgent, openPi, PI, reading, specOf, table } from '../fake/pi-mock.js';

const USAGE = { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 };
const LINK = 'https://pictures.example/p.png?X-Amz-Signature=secret-part';
const SIGNED = 'https://v3.fal.media/files/private/p.png?signature=signed-part';
const b64 = Buffer.from(PIXEL).toString('base64');

afterEach(() => vi.restoreAllMocks());

/** One Pi session on `input` over `chat`, run to its end. */
async function piSession(
  chat: ChatFetch,
  input: HarnessInput,
  spec: SessionSpec = specOf(),
): Promise<ReturnType<typeof reading>> {
  const harness = createPiHarness({ open: openPi, fetch: chat.fetch })({ runId: 'r1' });
  const session = reading(harness.start(spec, input));
  await session.turns(1);
  await session.session.close();
  await session.ended;
  await harness.end?.();
  return session;
}

describe('a picture on Pi (P6, D16)', () => {
  it('bytes with no upload flow go inline as a data URL, and no detail is sent when none is named', async () => {
    const chat = chatFetch(answer('seen', USAGE));
    await piSession(chat, [
      { type: 'text', text: 'look' },
      { type: 'image', mediaType: 'image/png', data: PIXEL },
    ]);
    expect(imagesOf(chat.calls[0]!)).toEqual([
      { type: 'image_url', image_url: { url: `data:image/png;base64,${b64}` } },
    ]);
  });

  it('a detail named on bytes is written into image_url.detail', async () => {
    const chat = chatFetch(answer('seen', USAGE));
    await piSession(chat, [{ type: 'image', mediaType: 'image/png', data: PIXEL, detail: 'low' }]);
    expect(imagesOf(chat.calls[0]!)).toEqual([
      { type: 'image_url', image_url: { url: `data:image/png;base64,${b64}`, detail: 'low' } },
    ]);
  });

  it('a link passes through as it is, with its detail', async () => {
    const chat = chatFetch(answer('seen', USAGE));
    await piSession(chat, [{ type: 'image', data: new URL(LINK), detail: 'high' }]);
    expect(imagesOf(chat.calls[0]!)).toEqual([
      { type: 'image_url', image_url: { url: LINK, detail: 'high' } },
    ]);
  });

  it('bytes with the provider’s flow are uploaded and sent as the link it gives; no byte reaches the request', async () => {
    const chat = chatFetch(answer('seen', USAGE));
    const link = vi.fn<(picture: unknown, signal?: AbortSignal) => Promise<URL>>(() =>
      Promise.resolve(new URL(SIGNED)),
    );
    const access = {
      kind: 'apiKey',
      provider: 'fal',
      apiKey: KEY,
      endpoint: fal.text,
      link,
    } as const;
    const session = await piSession(
      chat,
      [{ type: 'image', mediaType: 'image/png', data: PIXEL, detail: 'low' }],
      specOf({ access }),
    );
    expect(session.events.at(-1)).toMatchObject({ type: 'turnEnd', text: 'seen' });
    expect(link).toHaveBeenCalledTimes(1);
    expect(link.mock.calls[0]![0]).toEqual({ data: PIXEL, mediaType: 'image/png' });
    expect(imagesOf(chat.calls[0]!)).toEqual([
      { type: 'image_url', image_url: { url: SIGNED, detail: 'low' } },
    ]);
    expect(JSON.stringify(chat.calls[0]!.body)).not.toContain(b64);
  });

  it('an upload that fails sends no model request, and the session fails with the upload’s kind', async () => {
    const chat = chatFetch(answer('seen', USAGE));
    const link = () => Promise.reject(new AgentError('transient', 'fal gave no reply in 60 s'));
    const access = {
      kind: 'apiKey',
      provider: 'fal',
      apiKey: KEY,
      endpoint: fal.text,
      link,
    } as const;
    const session = await piSession(
      chat,
      [{ type: 'image', mediaType: 'image/png', data: PIXEL }],
      specOf({ access }),
    );
    expect(chat.calls).toEqual([]);
    expect(session.events.at(-1)).toMatchObject({
      type: 'error',
      error: { kind: 'transient', message: 'fal gave no reply in 60 s' },
    });
    expect(session.events.at(-1)).not.toHaveProperty('cost');
  });
});

describe('run() with pictures (P6)', () => {
  it('a link part reaches the model as it is', async () => {
    const chat = chatFetch(answer('seen', USAGE));
    const { agent } = mockAgent({ open: openPi, fetch: chat.fetch });
    let last: unknown;
    for await (const event of agent.run({
      input: [
        { type: 'text', text: 'look' },
        { type: 'image', data: new URL(LINK), detail: 'low' },
      ],
      model: PI,
      tooling: 'none',
    }))
      last = event;
    expect(last).toMatchObject({ type: 'done', text: 'seen' });
    expect(imagesOf(chat.calls[0]!)).toEqual([
      { type: 'image_url', image_url: { url: LINK, detail: 'low' } },
    ]);
  });

  it('bytes go by the media adapter’s flow of the harness’s provider, on the agent’s key', async () => {
    const chat = chatFetch(answer('seen', USAGE));
    const link = vi.fn<(access: unknown, picture: unknown) => Promise<URL>>(() =>
      Promise.resolve(new URL(SIGNED)),
    );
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
      { harnesses: { pi: { auth: { provider: 'fal', apiKey: KEY } } } },
      { ...serverInternals(), retryDelaysMs: [0, 0, 0] },
    );
    let last: unknown;
    for await (const event of agent.run({
      input: [{ type: 'image', mediaType: 'image/png', data: PIXEL }],
      model: PI,
      tooling: 'none',
    }))
      last = event;
    expect(last).toMatchObject({ type: 'done' });
    expect(link.mock.calls[0]![0]).toEqual({ apiKey: KEY });
    expect(link.mock.calls[0]![1]).toEqual({ data: PIXEL, mediaType: 'image/png' });
    expect(imagesOf(chat.calls[0]!)).toEqual([{ type: 'image_url', image_url: { url: SIGNED } }]);
  });

  it.each([
    [
      'a link that is not https',
      { type: 'image', data: new URL('http://pictures.example/p.png') },
      'input: image part 1 is a link that is not https',
    ],
    [
      'a file link',
      { type: 'image', data: new URL('file:///tmp/p.png') },
      'input: image part 1 is a link that is not https',
    ],
    [
      'a detail outside low and high',
      { type: 'image', mediaType: 'image/png', data: PIXEL, detail: 'auto' },
      "input: image part 1 has detail 'auto'; it takes low or high",
    ],
    [
      'data that is neither bytes nor a link',
      { type: 'image', mediaType: 'image/png', data: 'https://pictures.example/p.png' },
      'input: image part 1 is neither bytes nor a URL',
    ],
    [
      'bytes with no media type',
      { type: 'image', data: PIXEL },
      'input: image part 1 is bytes with no mediaType',
    ],
  ])('refuses %s as invalid, before anything is sent, quoting no link', (_name, part, message) => {
    const chat = chatFetch(answer('seen', USAGE));
    const { agent } = mockAgent({ open: openPi, fetch: chat.fetch });
    const run = () =>
      agent.run({ input: [{ type: 'text', text: 'look' }, part] as never, model: PI });
    expect(run).toThrow(expect.objectContaining({ kind: 'invalid', message }));
    expect(chat.calls).toEqual([]);
  });
});

describe('a picture on Claude and Codex (P6)', () => {
  it('Claude sends a link as a URL source and bytes as base64', () => {
    expect(
      contentOf([
        { type: 'image', data: new URL(LINK) },
        { type: 'image', mediaType: 'image/png', data: PIXEL },
      ]),
    ).toEqual([
      { type: 'image', source: { type: 'url', url: LINK } },
      { type: 'image', source: { type: 'base64', media_type: 'image/png', data: b64 } },
    ]);
  });

  it('Codex sends a link as its URL', async () => {
    const started = startCodex(codexSpec(), [{ type: 'image', data: new URL(LINK) }]);
    await vi.waitFor(() => expect(started.server().paramsOf('turn/start')).toHaveLength(1));
    expect(started.server().paramsOf('turn/start')[0]?.['input']).toEqual([
      { type: 'image', url: LINK },
    ]);
  });

  const DETAILED: HarnessInput = [
    { type: 'text', text: 'look' },
    { type: 'image', mediaType: 'image/png', data: PIXEL, detail: 'low' },
  ];

  async function eventsOf(session: HarnessSession): Promise<unknown[]> {
    const events: unknown[] = [];
    for await (const event of session.events) events.push(event);
    await session.close();
    return events;
  }

  it('Claude refuses a part naming detail as invalid, sent: false, and starts nothing', async () => {
    const query = vi.fn();
    const session = createClaudeHarness({ query })({ runId: 'r' }).start(
      { ...codexSpec(), model: 'haiku' },
      DETAILED,
    );
    const events = await eventsOf(session);
    expect(events).toEqual([
      {
        type: 'error',
        error: expect.objectContaining({ kind: 'invalid', sent: false }) as unknown,
      },
    ]);
    expect((events[0] as { error: AgentError }).error.message).toBe(
      'claude takes no detail on a picture: image part 1 names one',
    );
    expect(query).not.toHaveBeenCalled();
  });

  it('Codex refuses a part naming detail as invalid, sent: false, and starts nothing', async () => {
    const started = startCodex(codexSpec(), DETAILED);
    await vi.waitFor(() => expect(started.done()).toBe(true));
    await started.session.close();
    expect(started.events).toEqual([
      {
        type: 'error',
        error: expect.objectContaining({
          kind: 'invalid',
          sent: false,
          message: 'codex takes no detail on a picture: image part 1 names one',
        }) as unknown,
      },
    ]);
    expect(started.server(0)).toBeUndefined();
  });
});
