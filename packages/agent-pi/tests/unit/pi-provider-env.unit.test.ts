// The edge path never calls `pi-ai`'s `provider-env`: the module whose `node:fs` load is on the edge allowlist
// (`pi-ai` `dist/utils/provider-env.js` l.19). With its every export replaced by one that throws, a Pi run through
// the edge registry against the mock server completes; a `pi-ai` request the adapter did not shape does call it.
import { openAICompletionsApi } from '@earendil-works/pi-ai/api/openai-completions.lazy';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';

import { createAgentFrom } from '../../../agent/src/agent.js';
import { edgeRegistry } from '../../../agent/src/registry.edge.js';
import { builtin } from '../../../agent/src/tools/presets.js';
import { piServer, type PiReplay } from '../../../agent/tests/contract/replay/pi-server.js';
import { pi } from '../../src/edge.js';
import { edgeFiles } from '../../src/env-edge.js';
import { answering, KEY, PI, type MockBody } from '../fake/pi-mock.js';

const called = vi.hoisted(() => ({ count: 0 }));

vi.mock('../../node_modules/@earendil-works/pi-ai/dist/utils/provider-env.js', () => ({
  getProviderEnvValue: (): never => {
    called.count += 1;
    throw new Error('provider-env was called');
  },
}));

const scratch = mkdtempSync(join(tmpdir(), 'agent-provider-env-test-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

describe('pi-ai’s provider-env, every export throwing', () => {
  let server: PiReplay | undefined;
  afterEach(async () => {
    vi.unstubAllGlobals();
    called.count = 0;
    await server?.close();
    server = undefined;
  });

  it('is the module pi-ai loads: a request with no cache retention set reads it and fails', async () => {
    const model = {
      type: 'chat',
      id: 'mock/model',
      name: 'mock',
      api: 'openai-completions',
      provider: 'openrouter',
      baseUrl: 'http://127.0.0.1:3/v1',
      reasoning: false,
      input: ['text'],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      contextWindow: 1000,
      maxTokens: 100,
    } as const;
    const events = openAICompletionsApi().stream(
      model as never,
      { messages: [{ role: 'user', content: 'hi', timestamp: 0 }] } as never,
      { apiKey: 'k' },
    );
    const result = await events.result();
    expect(result.stopReason).toBe('error');
    expect(result.errorMessage).toContain('provider-env was called');
    expect(called.count).toBe(1);
  });

  it('a Pi run through the edge registry completes, and never calls it', async () => {
    const replay = piServer({ name: 'provider-env', frames: [answering('hello', 'DONE')] });
    server = replay;
    const real = globalThis.fetch;
    // The edge registry sends through the platform's `fetch`: the endpoint's requests go to the mock server, whose
    // own requests to its local port go out as they are.
    vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) =>
      new Request(input).url.startsWith('http://127.0.0.1:')
        ? real(input, init)
        : replay.fetch(input, init),
    );
    const built = pi({ auth: { provider: 'fal', apiKey: KEY } });
    const agent = createAgentFrom(
      { ...edgeRegistry, adapters: { pi: built.adapter } },
      { harnesses: { pi: { auth: built.auth } }, tools: [builtin('all')] },
      { files: edgeFiles, tmpRoot: scratch },
    );
    let last: { type: string } | undefined;
    for await (const event of agent.run({ input: 'hello', model: PI })) last = event;

    expect(last).toMatchObject({ type: 'done', text: 'DONE' });
    expect(called.count).toBe(0);
    expect(replay.requests).toHaveLength(1);
    const body = replay.requests[0]!.body as MockBody;
    // The edge build's `all` level: no `bash`.
    expect(body.tools?.map((tool) => tool.function.name)).toEqual(['read', 'write', 'edit']);
  });
});
