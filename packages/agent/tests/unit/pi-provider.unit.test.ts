// Pi's provider registration against the mock server (D15, D22): every request carries
// `Authorization: <scheme> <the key in spec.access.apiKey>` and goes through the passed `fetch`; no decoy in the
// environment reaches a request; and the model each session is registered with.
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createAgentFrom } from '../../src/agent.js';
import { createPiHarness } from '../../src/harnesses/pi/adapter.js';
import { pi } from '../../src/harnesses/pi/harness.js';
import { createPiModels, outputModelId, PROVIDER_ID } from '../../src/harnesses/pi/provider.js';
import { serverInternals } from '../../src/host.server.js';
import { fal } from '../../src/providers/fal/provider.js';
import { filterTable } from '../../src/routing.js';
import { piServer, type PiReplay } from '../contract/replay/pi-server.js';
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

  it('a catalog model is priced, on openai-completions at the endpoint, under provider openrouter', () => {
    const made = createPiModels();
    expect(made.register(access, 'anthropic/claude-haiku-4.5')).toEqual({
      provider: PROVIDER_ID,
      modelId: 'anthropic/claude-haiku-4.5',
      priced: true,
    });
    const model = made.models.getModel(PROVIDER_ID, 'anthropic/claude-haiku-4.5');
    expect(model).toMatchObject({
      api: 'openai-completions',
      provider: 'openrouter',
      baseUrl: fal.text.baseUrl,
    });
    expect(model!.cost.input).toBeGreaterThan(0);
  });

  it('a model the catalog lacks is registered unpriced, so the endpoint answers for it', () => {
    const made = createPiModels();
    expect(made.register(access, 'openai/does-not-exist-zz9')).toEqual({
      provider: PROVIDER_ID,
      modelId: 'openai/does-not-exist-zz9',
      priced: false,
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
