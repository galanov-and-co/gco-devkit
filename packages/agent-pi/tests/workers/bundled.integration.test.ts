// The built edge build, run for free: the Worker of tests/workers/bundled (the live edge case's Worker, bundled by
// Wrangler from the package's name as a consumer's is) under Miniflare, its fal requests answered from the
// recording of the live file round trip by the outbound service of the `workerd` tests. The `*.workers.test.ts`
// files run `src/`; this one runs what Wrangler makes of `dist/`, so `pnpm build` comes first: run alone after a
// change to `src/`, it measures the build before the change (`pnpm build && pnpm exec vitest run <this file>`).
import { Request } from 'miniflare';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import recording from '../contract/recordings/pi/file-roundtrip.json' with { type: 'json' };
import { buildEdgeWorker, startEdgeWorker } from '../live/edge-worker/host.js';
import type { Answered } from '../live/edge-worker/worker.js';
import type { Refusals } from './bundled/worker.js';
import { decoysIn, HOST_DECOYS } from './decoys.js';
import { replayOutbound, type OutboundLog } from './outbound.js';

const KEY = 'the-passed-key';
const NONCE = 'FALCON-CORAL';
const UUID_V7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

const out = mkdtempSync(path.join(tmpdir(), 'agent-bundled-test-'));
const outbound = replayOutbound();
let worker: ReturnType<typeof startEdgeWorker>;

beforeAll(() => {
  worker = startEdgeWorker({
    script: buildEdgeWorker(path.join(out, 'dist'), 'tests/workers/bundled/wrangler.jsonc'),
    bindings: { AGENT_LIVE_FAL_KEY: KEY, ...HOST_DECOYS },
    outbound,
  });
}, 120_000);

afterAll(async () => {
  await worker.dispose();
  rmSync(out, { recursive: true, force: true });
});

describe('the bundled Worker, replayed', () => {
  it('runs the file round trip on the passed key, with nothing of the host’s in a request', async () => {
    await outbound(
      new Request('https://replay.test/load', {
        method: 'POST',
        body: JSON.stringify(recording.frames),
      }),
    );
    const response = await worker.dispatchFetch('https://edge.test/', {
      method: 'POST',
      body: JSON.stringify({
        input: [
          'Follow these steps exactly, one tool call at a time.',
          `1. Call the write tool once to create the file out.txt (that relative path) holding exactly the text ${NONCE}.`,
          '2. Call the read tool once on out.txt (that relative path).',
          '3. Answer with the text the read tool returned as nonce.',
        ].join('\n'),
        output: {
          type: 'object',
          properties: { nonce: { type: 'string' } },
          required: ['nonce'],
          additionalProperties: false,
        },
        model: 'openai/gpt-5-nano',
      }),
    });
    const text = await response.text();
    expect(response.status, text).toBe(200);
    const answered = JSON.parse(text) as Answered;
    expect(answered.events.at(-1)).toMatchObject({ type: 'done', output: { nonce: NONCE } });
    // Written and read in the Worker's `/tmp`.
    expect(answered.file).toBe(NONCE);

    const logged = await outbound(new Request('https://replay.test/log'));
    const { requests, unplayed } = (await logged.json()) as OutboundLog;
    expect(unplayed).toBe(0);
    expect(requests.map((request) => `${request.method} ${request.url}`)).toEqual(
      Array.from(
        { length: 3 },
        () => 'POST https://fal.run/openrouter/router/openai/v1/chat/completions',
      ),
    );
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
    // One affinity id for the conversation, on every request.
    const ids = requests.map((request) => request.headers['x-session-id']);
    expect(ids[0]).toMatch(UUID_V7);
    expect(ids).toEqual([ids[0], ids[0], ids[0]]);

    // The host's variables were the Worker's to read, and none reached a request.
    expect(answered.environment).toEqual(HOST_DECOYS);
    expect(decoysIn(JSON.stringify(requests))).toEqual([]);
  }, 120_000);

  it('refuses Claude and Codex by the package’s name and by its edge entry, naming what each needs', async () => {
    const response = await worker.dispatchFetch('https://edge.test/refusals');
    const said = {
      claude: 'claude is not available in the edge build: it needs Node and the Claude Code binary',
      codex: 'codex is not available in the edge build: it needs Node and the Codex binary',
    };
    expect((await response.json()) as Refusals).toEqual({ name: said, edgeEntry: said });
  }, 120_000);
});
