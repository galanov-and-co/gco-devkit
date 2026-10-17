// Pi's provider registration against the mock server (D15, D22): every request carries
// `Authorization: <scheme> <the key in spec.access.apiKey>` and goes through the passed `fetch`; no decoy in the
// environment reaches a request; and the model each session is registered with.
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createAgentFrom } from '../../../agent/src/agent.js';
import { pi } from '../../../agent/src/declarations/pi.js';
import { serverInternals } from '../../../agent/src/host.server.js';
import { fal } from '../../../agent/src/providers/fal/provider.js';
import { filterTable } from '../../../agent/src/routing.js';
import { piServer, type PiReplay } from '../../../agent/tests/contract/replay/pi-server.js';
import { createPiHarness } from '../../src/adapter.server.js';
import { vouched, createPiModels, outputModelId, PROVIDER_ID } from '../../src/provider.js';
import {
  KEY,
  mockAgent,
  openPi,
  PI,
  reading,
  refusing,
  specOf,
  table,
  type MockBody,
} from '../fake/pi-mock.js';

const DECOYS = ['FAL_KEY', 'OPENROUTER_API_KEY', 'OPENAI_API_KEY', 'ANTHROPIC_API_KEY'];

let replay: PiReplay | undefined;
const serve = (...users: string[]): PiReplay =>
  (replay = piServer({ name: 'mock', frames: users.map((user) => refusing(user)) }));

afterEach(async () => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  await replay?.close();
  replay = undefined;
});

/** A `fetch` that counts and keeps each request's URL before passing it on. */
function counting(inner: typeof fetch): { fetch: typeof fetch; urls: string[] } {
  const urls: string[] = [];
  return {
    urls,
    fetch: (input, init) => {
      urls.push(new Request(input, init).url);
      return inner(input, init);
    },
  };
}

async function final(run: AsyncIterable<{ type: string }>): Promise<unknown> {
  let last: unknown;
  for await (const event of run) last = event;
  return last;
}

describe('Pi’s provider registration (D15, D22)', () => {
  it('every request carries Authorization: Key <the passed key> and goes through the passed fetch', async () => {
    for (const name of DECOYS) vi.stubEnv(name, `decoy-${name}`);
    const server = serve('hi', 'hi', 'hi', 'hi');
    const passed = counting(server.fetch);
    const { agent } = mockAgent({ open: openPi, fetch: passed.fetch });
    expect(await final(agent.run({ input: 'hi', model: PI, tooling: 'none' }))).toMatchObject({
      type: 'error',
      kind: 'transient',
    });
    // The first request and the core's three retries: every one through the passed fetch, to the endpoint's URL.
    expect(passed.urls).toEqual(Array(4).fill(`${fal.text.baseUrl}/chat/completions`));
    expect(server.requests).toHaveLength(4);
    for (const request of server.requests) {
      expect(request.headers['authorization']).toBe(`Key ${KEY}`);
      const sent = JSON.stringify(request);
      for (const name of DECOYS) expect(sent).not.toContain(`decoy-${name}`);
    }
  });

  it('with the decoys set and no key passed, createAgent throws and the mock server receives nothing', () => {
    for (const name of DECOYS) vi.stubEnv(name, `decoy-${name}`);
    const server = serve('hi');
    const registry = {
      build: 'server' as const,
      harnesses: [pi],
      providers: [fal],
      adapters: { pi: createPiHarness({ open: openPi, fetch: server.fetch }) },
      table,
      routes: filterTable(table, [pi], 'server'),
    };
    expect(() =>
      createAgentFrom(
        registry,
        { harnesses: { pi: { auth: { provider: 'fal' } as never } } },
        serverInternals(),
      ),
    ).toThrow('pi: apiKey must be a non-empty string');
    expect(server.requests).toEqual([]);
  });

  it('takes the scheme and the base URL from the endpoint the core hands it', async () => {
    const server = serve('hi');
    const passed = counting(server.fetch);
    const harness = createPiHarness({ open: openPi, fetch: passed.fetch })({ runId: 'r1' });
    const endpoint = { ...fal.text, baseUrl: 'https://example.test/v9', authScheme: 'Bearer' };
    const session = reading(
      harness.start(
        specOf({ access: { kind: 'apiKey', provider: 'fal', apiKey: 'another-key', endpoint } }),
        'hi',
      ),
    );
    await session.ended;
    await session.session.close();
    await harness.end?.();
    expect(passed.urls).toEqual(['https://example.test/v9/chat/completions']);
    expect(server.requests[0]!.headers['authorization']).toBe('Bearer another-key');
  });

  it.each([
    '',
    '   ',
    'fal.run/v1',
    '/v1',
    '//fal.run/v1',
    'ftp://example.test/v1',
    'file:///v1',
    'https://[example.test/v1',
    'https:///v1',
  ])(
    'a base URL of %j is refused as invalid before any request, and OPENAI_BASE_URL is not used in its place',
    async (baseUrl) => {
      vi.stubEnv('OPENAI_BASE_URL', 'https://decoy-openai-base-url.invalid/v1');
      const endpoint = { ...fal.text, baseUrl };
      const access = { kind: 'apiKey', provider: 'fal', apiKey: KEY, endpoint } as const;
      expect(() => createPiModels().register(access, 'openai/gpt-5-nano')).toThrow(
        expect.objectContaining({
          kind: 'invalid',
          message: 'pi: the endpoint’s base URL must be an absolute http(s) URL',
        }),
      );
      const server = serve('hi');
      const passed = counting(server.fetch);
      const harness = createPiHarness({ open: openPi, fetch: passed.fetch })({ runId: 'r1' });
      const session = reading(harness.start(specOf({ access }), 'hi'));
      await session.ended;
      await session.session.close();
      await harness.end?.();
      expect(passed.urls).toEqual([]);
      expect(session.events).toMatchObject([
        {
          type: 'error',
          error: {
            kind: 'invalid',
            message: 'pi: the endpoint’s base URL must be an absolute http(s) URL',
          },
        },
      ]);
    },
  );

  it('sends Pi’s affinity header, a conversation’s own id and never the key', async () => {
    const server = serve('hi');
    const harness = createPiHarness({ open: openPi, fetch: server.fetch })({ runId: 'r1' });
    const session = reading(harness.start(specOf(), 'hi'));
    await session.ended;
    await session.session.close();
    await harness.end?.();
    const id = server.requests[0]!.headers['x-session-id'];
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(id).not.toContain(KEY);
  });
});

describe('the model a session is registered with (D12, D17, D22)', () => {
  const access = { kind: 'apiKey', provider: 'fal', apiKey: KEY, endpoint: fal.text } as const;

  it('both of the provider’s streams go out through the passed fetch, with the key', async () => {
    const server = serve('plain', 'simple');
    const passed = counting(server.fetch);
    const made = createPiModels(passed.fetch);
    const ref = made.register(access, 'openai/gpt-5-nano');
    const model = made.models.getModel(ref.provider, ref.modelId)!;
    const context = (text: string) => ({
      messages: [{ role: 'user' as const, content: text, timestamp: 0 }],
    });
    const plain = await made.models.complete(model, context('plain'));
    const simple = await made.models.completeSimple(model, context('simple'));
    // The mock server refuses both: each answer is the error its request met there.
    expect(plain.stopReason).toBe('error');
    expect(simple.stopReason).toBe('error');
    expect(passed.urls).toEqual([
      `${fal.text.baseUrl}/chat/completions`,
      `${fal.text.baseUrl}/chat/completions`,
    ]);
    expect(server.requests.map((request) => request.headers['authorization'])).toEqual([
      `Key ${KEY}`,
      `Key ${KEY}`,
    ]);
  });

  it('a request its signal ends before the reply is held to that reply, then ended (src/held-fetch.ts)', async () => {
    const signals: AbortSignal[] = [];
    let reply: (response: Response) => void = () => undefined;
    const made = createPiModels((_input, init) => {
      signals.push(init!.signal!);
      return new Promise<Response>((resolve) => (reply = resolve));
    });
    const ref = made.register(access, 'openai/gpt-5-nano');
    const model = made.models.getModel(ref.provider, ref.modelId)!;
    const ender = new AbortController();
    const answered = made.models.complete(
      model,
      { messages: [{ role: 'user' as const, content: 'hi', timestamp: 0 }] },
      { signal: ender.signal },
    );
    await vi.waitFor(() => expect(signals).toHaveLength(1));
    ender.abort(new Error('the run ended'));
    expect((await answered).stopReason).toBe('aborted');
    expect(signals[0]!.aborted).toBe(false);
    reply(new Response('{}', { status: 200 }));
    await vi.waitFor(() => expect(signals[0]!.aborted).toBe(true));
  });

  /** What the host's environment would add to a request through the OpenAI SDK Pi sends with. */
  const HOST = {
    OPENAI_ORG_ID: 'decoy-OPENAI_ORG_ID',
    OPENAI_PROJECT_ID: 'decoy-OPENAI_PROJECT_ID',
    // One line a header: the four names the package sends, each with a value of the host's, and one other.
    OPENAI_CUSTOM_HEADERS: [
      'Accept: text/decoy-accept',
      'Authorization: Bearer decoy-authorization',
      'Content-Type: text/decoy-content-type',
      'x-session-id: decoy-session',
      'x-host-custom: decoy-OPENAI_CUSTOM_HEADERS',
    ].join('\n'),
  };
  // The four the package vouches for, and the one fal's declaration fixes for its endpoint.
  const ALLOWED = [
    'accept',
    'authorization',
    'content-type',
    'x-session-id',
    'x-app-fal-disable-fallback',
  ];

  /** A `fetch` that keeps each request's headers as the package handed them over, and refuses the request. */
  function headersSeen(): { fetch: typeof fetch; seen: Record<string, string>[] } {
    const seen: Record<string, string>[] = [];
    return {
      seen,
      fetch: (input, init) => {
        const headers = new Headers(
          init?.headers ?? (input instanceof Request ? input.headers : undefined),
        );
        seen.push(Object.fromEntries(headers.entries()));
        return Promise.resolve(
          new Response(JSON.stringify({ error: { message: 'no', code: 400 } }), { status: 400 }),
        );
      },
    };
  }

  const sentWith = async (made: ReturnType<typeof createPiModels>): Promise<void> => {
    const ref = made.register(access, 'openai/gpt-5-nano');
    const model = made.models.getModel(ref.provider, ref.modelId)!;
    const context = { messages: [{ role: 'user' as const, content: 'hi', timestamp: 0 }] };
    await made.models.complete(model, context, { sessionId: 'session-1' });
    await made.models.completeSimple(model, context, { sessionId: 'session-1' });
  };

  it('nothing of the host’s environment reaches a request: only the allowlisted headers go out, through the passed fetch', async () => {
    for (const [name, value] of Object.entries(HOST)) vi.stubEnv(name, value);
    const passed = headersSeen();
    await sentWith(createPiModels(passed.fetch));
    expect(passed.seen).toHaveLength(2);
    for (const headers of passed.seen) {
      expect(Object.keys(headers).filter((name) => !ALLOWED.includes(name))).toEqual([]);
      expect(headers['authorization']).toBe(`Key ${KEY}`);
      expect(headers['x-session-id']).toBe('session-1');
      expect(headers['content-type']).toBe('application/json');
      // Pi's own user agent names the host's OS, its release and its architecture: it is not sent on.
      expect(headers['user-agent']).toBeUndefined();
      expect(headers['accept']).toBe('application/json');
      expect(JSON.stringify(headers)).not.toContain('decoy-');
    }
  });

  it('a request handed over as a Request object keeps its own values of the four headers and loses the others', async () => {
    const passed = headersSeen();
    await vouched(passed.fetch, { authorization: `Key ${KEY}`, sessionId: 'session-1' })(
      new Request('https://endpoint.invalid/v1/chat/completions', {
        method: 'POST',
        headers: {
          authorization: `Key ${KEY}`,
          'content-type': 'application/json',
          'x-session-id': 'session-1',
          'openai-organization': 'decoy-org',
        },
        body: '{}',
      }),
    );
    expect(passed.seen).toEqual([
      {
        accept: 'application/json',
        authorization: `Key ${KEY}`,
        'content-type': 'application/json',
        'x-session-id': 'session-1',
      },
    ]);
  });

  it('the headers passed beside a Request are the ones read, not the Request’s own', async () => {
    const passed = headersSeen();
    await vouched(passed.fetch, { authorization: `Key ${KEY}` })(
      new Request('https://endpoint.invalid/v1/chat/completions', {
        method: 'POST',
        headers: { authorization: `Key ${KEY}`, 'content-type': 'application/json' },
        body: '{}',
      }),
      { headers: { 'content-type': 'application/json' } },
    );
    expect(passed.seen).toEqual([
      { accept: 'application/json', 'content-type': 'application/json' },
    ]);
  });

  it.each([
    ['accept', { accept: 'text/x-host-accept' }, {}],
    ['content-type', { 'content-type': 'text/x-host' }, {}],
    ['authorization', { authorization: 'Bearer host-token' }, {}],
    ['x-session-id', { 'x-session-id': 'host-session' }, {}],
    [
      'x-session-id on a request with no session',
      { 'x-session-id': 'host-session' },
      { sessionId: undefined },
    ],
    // The SDK's own `Bearer <key>`, where the request resolved no `Authorization` of its own.
    [
      'authorization on a request with none',
      { authorization: `Bearer ${KEY}` },
      { authorization: undefined },
    ],
  ])('a value of %s that is not the request’s own is not sent', async (_name, sent, own) => {
    const passed = headersSeen();
    await vouched(passed.fetch, { authorization: `Key ${KEY}`, sessionId: 'session-1', ...own })(
      'https://endpoint.invalid/v1/chat/completions',
      { method: 'POST', headers: sent, body: '{}' },
    );
    expect(passed.seen).toEqual([{ accept: 'application/json' }]);
  });

  it.each([
    ['none', undefined],
    ['short', 'session-1'],
    ['long', 'session-1'],
    [undefined, 'session-1'],
  ] as const)(
    'on a request with cacheRetention %s, a host x-session-id equal to the request’s session id gives %s: Pi sends its id only with a cache',
    async (cacheRetention, sent) => {
      vi.stubEnv('OPENAI_CUSTOM_HEADERS', 'x-session-id: session-1');
      const passed = headersSeen();
      const made = createPiModels(passed.fetch);
      const ref = made.register(access, 'openai/gpt-5-nano');
      const model = made.models.getModel(ref.provider, ref.modelId)!;
      const context = { messages: [{ role: 'user' as const, content: 'hi', timestamp: 0 }] };
      await made.models.completeSimple(model, context, {
        sessionId: 'session-1',
        ...(cacheRetention === undefined ? {} : { cacheRetention }),
      });
      expect(passed.seen.map((headers) => headers['x-session-id'])).toEqual([sent]);
    },
  );

  it.each([
    'HTTPS://example.test/v9',
    'http://example.test:8443',
    'https://example.test:8443/a/b/v9',
    'http://[::1]:8443/v1',
    'http://127.0.0.1/v1',
  ])('a base URL of %j is accepted, and the request goes to that host', async (baseUrl) => {
    const server = serve('hi');
    const passed = counting(server.fetch);
    const harness = createPiHarness({ open: openPi, fetch: passed.fetch })({ runId: 'r1' });
    const endpoint = { ...fal.text, baseUrl };
    const session = reading(
      harness.start(
        specOf({ access: { kind: 'apiKey', provider: 'fal', apiKey: KEY, endpoint } }),
        'hi',
      ),
    );
    await session.ended;
    await session.session.close();
    await harness.end?.();
    // The mock server's own refusal: the request was built and sent.
    expect(session.events.at(-1)).toMatchObject({ type: 'error', error: { kind: 'transient' } });
    expect(passed.urls.map((url) => new URL(url).href)).toEqual([
      new URL(`${baseUrl}/chat/completions`).href,
    ]);
  });

  it('with no fetch passed, the platform’s fetch gets the same allowlisted headers', async () => {
    for (const [name, value] of Object.entries(HOST)) vi.stubEnv(name, value);
    const platform = headersSeen();
    vi.stubGlobal('fetch', platform.fetch);
    await sentWith(createPiModels());
    expect(platform.seen).toHaveLength(2);
    for (const headers of platform.seen) {
      expect(Object.keys(headers).filter((name) => !ALLOWED.includes(name))).toEqual([]);
      expect(JSON.stringify(headers)).not.toContain('decoy-');
    }
  });

  it('a catalog model is registered on openai-completions at the endpoint, under provider openrouter', () => {
    const made = createPiModels();
    expect(made.register(access, 'anthropic/claude-haiku-4.5')).toEqual({
      provider: PROVIDER_ID,
      modelId: 'anthropic/claude-haiku-4.5',
    });
    const model = made.models.getModel(PROVIDER_ID, 'anthropic/claude-haiku-4.5');
    expect(model).toMatchObject({
      api: 'openai-completions',
      provider: 'openrouter',
      baseUrl: fal.text.baseUrl,
    });
  });

  it('a model the catalog lacks is registered all the same, so the endpoint answers for it', () => {
    const made = createPiModels();
    expect(made.register(access, 'openai/does-not-exist-zz9')).toEqual({
      provider: PROVIDER_ID,
      modelId: 'openai/does-not-exist-zz9',
    });
    expect(made.models.getModel(PROVIDER_ID, 'openai/does-not-exist-zz9')).toMatchObject({
      cost: { input: 0, output: 0 },
    });
  });

  it('a session with output gets a clone carrying response_format, the same id for the same schema', () => {
    const made = createPiModels();
    const schema = { type: 'object', properties: { a: { type: 'string' } } };
    const ref = made.register(access, 'openai/gpt-5-nano', schema);
    expect(ref.modelId).toBe(outputModelId('openai/gpt-5-nano', schema));
    expect(ref.modelId).not.toBe('openai/gpt-5-nano');
    expect(createPiModels().register(access, 'openai/gpt-5-nano', schema).modelId).toBe(
      ref.modelId,
    );
    expect(made.models.getModel(PROVIDER_ID, ref.modelId)!.samplingParams).toMatchObject({
      response_format: {
        type: 'json_schema',
        json_schema: { name: 'output', schema, strict: true },
      },
    });
    // The plain model stays registered beside it, without the schema.
    expect(
      made.models.getModel(PROVIDER_ID, 'openai/gpt-5-nano')!.samplingParams?.['response_format'],
    ).toBeUndefined();
  });

  it('refuses a subscription', () => {
    expect(() => createPiModels().register({ kind: 'subscription' }, 'openai/gpt-5-nano')).toThrow(
      'pi takes an API key, never a subscription',
    );
  });

  it('a clone’s request names the real model and carries the schema', async () => {
    const server = serve('hi');
    const harness = createPiHarness({ open: openPi, fetch: server.fetch })({ runId: 'r1' });
    const schema = { type: 'object', properties: { a: { type: 'string' } } };
    const session = reading(harness.start(specOf({ output: schema }), 'hi'));
    await session.ended;
    await session.session.close();
    await harness.end?.();
    const body = server.requests[0]!.body as MockBody;
    expect(body.model).toBe('openai/gpt-5-nano');
    expect(body.response_format).toEqual({
      type: 'json_schema',
      json_schema: { name: 'output', schema, strict: true },
    });
  });
});
