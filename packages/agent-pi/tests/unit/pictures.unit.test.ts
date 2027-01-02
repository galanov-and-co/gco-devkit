// A picture part of `run()`'s input is bytes or an `https` link, with an optional `detail`. On Pi, bytes go
// up by the provider's storage flow and reach the model as the link it gives, a link passes through, and `detail` is
// written into the part's `image_url.detail`; with no flow (a registry without the provider's media adapter), bytes
// stay inline. Claude and Codex pass a link through and refuse a part naming `detail`: each package's own
// tests/unit/<harness>-pictures.unit.test.ts.
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createAgentFrom } from '../../../agent/src/agent.js';
import type {
  HarnessInput,
  MediaAdapter,
  Registry,
  SessionSpec,
} from '../../../agent/src/contracts.js';
import { pi } from '../../../agent/src/declarations/pi.js';
import { AgentError } from '../../../agent/src/errors.js';
import { serverInternals } from '../../../agent/src/host.server.js';
import { fal } from '../../../agent/src/providers/fal/provider.js';
import { filterTable } from '../../../agent/src/routing.js';
import { PIXEL } from '../../../agent/tests/fake/fal-queue.js';
import { createPiHarness } from '../../src/adapter.server.js';
import { answer, chatFetch, imagesOf, type ChatFetch } from '../fake/chat-fetch.js';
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

describe('a picture on Pi', () => {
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

  it.each([
    ['kind', { kind: 'transient', message: 'fal gave no reply in 60 s' }],
    ['reason', { kind: 'auth', message: 'locked', reason: 'account_needs_top_up' }],
  ] as const)(
    'an upload that fails sends no model request, and the session fails with the upload’s %s',
    async (_, failed) => {
      const chat = chatFetch(answer('seen', USAGE));
      const link = () =>
        Promise.reject(
          new AgentError(
            failed.kind,
            failed.message,
            'reason' in failed ? { reason: failed.reason } : {},
          ),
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
        [{ type: 'image', mediaType: 'image/png', data: PIXEL }],
        specOf({ access }),
      );
      expect(chat.calls).toEqual([]);
      expect(session.events.at(-1)).toMatchObject({
        type: 'error',
        error: { ...failed, sent: false },
      });
      expect(session.events.at(-1)).not.toHaveProperty('cost');
    },
  );
});

describe('a media type the core did not check, handed to the adapter', () => {
  const HOSTILE = 'http://169.254.169.254/latest/meta-data';

  it('bytes typed as a link’s type never leave as a link: the bytes are not read as an address', async () => {
    const chat = chatFetch(answer('seen', USAGE));
    const data = new TextEncoder().encode(HOSTILE);
    await piSession(chat, [{ type: 'image', mediaType: 'text/uri-list', data }]);
    expect(imagesOf(chat.calls[0]!)).toEqual([
      {
        type: 'image_url',
        image_url: {
          url: `data:application/octet-stream;base64,${Buffer.from(data).toString('base64')}`,
        },
      },
    ]);
    expect(JSON.stringify(chat.calls[0]!.body)).not.toContain(HOSTILE);
  });

  it('bytes typed as a link’s type are not handed to the upload flow as a link either', async () => {
    const chat = chatFetch(answer('seen', USAGE));
    const link = vi.fn<(picture: unknown, signal?: AbortSignal) => Promise<URL>>(() =>
      Promise.resolve(new URL(SIGNED)),
    );
    const data = new TextEncoder().encode(HOSTILE);
    await piSession(
      chat,
      [{ type: 'image', mediaType: 'text/uri-list;detail=high', data }],
      specOf({
        access: { kind: 'apiKey', provider: 'fal', apiKey: KEY, endpoint: fal.text, link },
      }),
    );
    expect(link.mock.calls[0]![0]).toEqual({ data, mediaType: 'application/octet-stream' });
    expect(imagesOf(chat.calls[0]!)).toEqual([{ type: 'image_url', image_url: { url: SIGNED } }]);
  });

  it.each(['image/png;detail=high', 'image/png;detail=low;x=1', 'image/png; detail=high'])(
    'a detail written into the media type (%s) sets no image_url.detail',
    async (mediaType) => {
      const chat = chatFetch(answer('seen', USAGE));
      await piSession(chat, [{ type: 'image', mediaType, data: PIXEL }]);
      expect(imagesOf(chat.calls[0]!)).toEqual([
        { type: 'image_url', image_url: { url: `data:application/octet-stream;base64,${b64}` } },
      ]);
    },
  );

  it('the part’s own detail is still the one sent', async () => {
    const chat = chatFetch(answer('seen', USAGE));
    await piSession(chat, [
      { type: 'image', mediaType: 'image/png;detail=high', data: PIXEL, detail: 'low' },
    ]);
    expect(imagesOf(chat.calls[0]!)).toEqual([
      {
        type: 'image_url',
        image_url: { url: `data:application/octet-stream;base64,${b64}`, detail: 'low' },
      },
    ]);
  });
});

describe('run() with pictures', () => {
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
    [
      'bytes typed as a link',
      {
        type: 'image',
        mediaType: 'text/uri-list',
        data: new TextEncoder().encode('http://169.254.169.254/latest/meta-data'),
      },
      'input: image part 1 is bytes whose mediaType is not an image type with no parameter',
    ],
    [
      'bytes whose media type carries a detail',
      { type: 'image', mediaType: 'image/png;detail=high', data: PIXEL },
      'input: image part 1 is bytes whose mediaType is not an image type with no parameter',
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
