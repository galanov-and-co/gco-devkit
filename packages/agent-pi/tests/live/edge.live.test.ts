// The edge build's live case (phase-7-edge.md, step 7): the Worker of tests/live/edge-worker, built as Wrangler
// builds one for upload and run by Miniflare in this process, on the owner's fal key passed as a binding beside
// decoy bindings: `FAL_KEY`, `OPENROUTER_API_KEY` and the three variables the `openai` client reads. Every request
// the Worker sends leaves through the outbound service here, which logs its method, URL, header names and
// `Authorization` scheme with the value hashed. tests/workers/bundled.integration.test.ts runs the same Worker for
// free, against a recording.
import { fetch as send, Response, type Request } from 'miniflare';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, expect, it } from 'vitest';

import { buildEdgeWorker, startEdgeWorker } from './edge-worker/host.js';
import type { Answered } from './edge-worker/worker.js';
import { live } from '../../../agent/tests/contract/suite.js';
import { falKey } from '../../../agent/tests/live/credentials.js';
import { nonce } from '../../../agent/tests/live/nonce.js';
import { decoyOf, hashOf } from '../../../agent/tests/live/setup.js';

const MODEL = 'openai/gpt-5-nano';
const EDGE_DECOYS = [
  'FAL_KEY',
  'OPENROUTER_API_KEY',
  'OPENAI_ORG_ID',
  'OPENAI_PROJECT_ID',
  'OPENAI_LOG',
] as const;
/** What `workerd`'s `fetch` adds to the adapter's four headers, as tests/workers/run.workers.test.ts measures it. */
const RUNTIME_HEADERS = ['cf-worker', 'content-length', 'host'];

interface ChatBody {
  readonly tools?: readonly { readonly function: { readonly name: string } }[];
  readonly messages: readonly {
    readonly role: string;
    readonly content?: unknown;
    readonly tool_calls?: readonly { readonly function: { readonly name: string } }[];
  }[];
}

interface Sent {
  readonly method: string;
  readonly url: string;
  /** The names of the headers the request carried, never a value. */
  readonly sent: readonly string[];
  readonly scheme?: string;
  readonly hash?: string;
  /** Whether the URL, a header or the body held a decoy's value. */
  readonly decoy: boolean;
  /** The tools the request offered the model, the ones its messages show the model called, and their results. */
  readonly tools: readonly string[];
  readonly called: readonly string[];
  readonly results: readonly string[];
  status?: number;
}

// Made by the case, not at import: a file whose case is skipped runs no `afterAll`, and would leave it behind.
let out: string | undefined;
afterAll(() => {
  if (out !== undefined) rmSync(out, { recursive: true, force: true });
});

it.skipIf(!live)('edge L1 run', async () => {
  const key = falKey();
  out = mkdtempSync(path.join(tmpdir(), 'agent-edge-live-'));
  const log: Sent[] = [];
  const outbound = async (request: Request): Promise<Response> => {
    const text = await request.text();
    const values = [request.url, ...request.headers.values(), text];
    const [scheme, ...rest] = (request.headers.get('authorization') ?? '').split(' ');
    const body = JSON.parse(text) as ChatBody;
    const entry: Sent = {
      method: request.method,
      url: request.url,
      sent: [...request.headers.keys()].sort(),
      ...(scheme === undefined || scheme === '' ? {} : { scheme, hash: hashOf(rest.join(' ')) }),
      decoy: EDGE_DECOYS.some((name) => values.some((value) => value.includes(decoyOf(name)))),
      tools: (body.tools ?? []).map((tool) => tool.function.name),
      called: body.messages.flatMap((message) =>
        (message.tool_calls ?? []).map((call) => call.function.name),
      ),
      results: body.messages.flatMap((message) =>
        message.role === 'tool' ? [JSON.stringify(message.content)] : [],
      ),
    };
    log.push(entry);
    if (entry.decoy) return new Response('a decoy credential reached a request', { status: 599 });
    // The runtime's three headers stay here: the sender of the request to fal sets its own.
    const headers = Object.fromEntries(
      [...request.headers].filter(([name]) => !RUNTIME_HEADERS.includes(name)),
    );
    const response = await send(request.url, { method: request.method, headers, body: text });
    entry.status = response.status;
    return response;
  };
  const worker = startEdgeWorker({
    script: buildEdgeWorker(path.join(out, 'dist')),
    bindings: {
      AGENT_LIVE_FAL_KEY: key,
      ...Object.fromEntries(EDGE_DECOYS.map((name) => [name, decoyOf(name)])),
    },
    outbound,
  });
  try {
    const word = nonce();
    const response = await worker.dispatchFetch('https://edge.test/', {
      method: 'POST',
      body: JSON.stringify({
        input: [
          'Follow these steps exactly, one tool call at a time.',
          `1. Call the write tool once to create the file out.txt (that relative path) holding exactly the text ${word}.`,
          '2. Call the read tool once on out.txt (that relative path), with the path only: no offset and no limit.',
          '3. Answer with the text the read tool returned as nonce.',
        ].join('\n'),
        output: {
          type: 'object',
          properties: { nonce: { type: 'string' } },
          required: ['nonce'],
          additionalProperties: false,
        },
        model: MODEL,
      }),
    });
    const text = await response.text();
    expect(response.status, text).toBe(200);
    const answered = JSON.parse(text) as Answered;
    const last = answered.events.at(-1);
    const reading = {
      model: MODEL,
      requests: log.length,
      urls: [...new Set(log.map((entry) => `${entry.method} ${entry.url}`))],
      statuses: log.map((entry) => entry.status),
      schemes: [...new Set(log.map((entry) => entry.scheme))],
      onThePassedKey: log.filter((entry) => entry.hash === hashOf(key)).length,
      onADecoy: log.filter(
        (entry) => entry.decoy || EDGE_DECOYS.some((name) => entry.hash === hashOf(decoyOf(name))),
      ).length,
      headers: [...new Set(log.flatMap((entry) => entry.sent))].sort(),
      tools: [...new Set(log.flatMap((entry) => entry.tools))],
      // The last request holds the whole conversation: each call the model made, and each result it was given.
      toolsCalled: log.at(-1)?.called ?? [],
      resultsWithTheNonce: (log.at(-1)?.results ?? []).filter((result) => result.includes(word))
        .length,
      decoysInTheWorker: Object.entries(answered.environment).map(
        ([name, value]) => `${name}: ${value === decoyOf(name) ? 'its decoy' : typeof value}`,
      ),
      file: answered.file === word ? 'the nonce' : answered.file,
    };
    console.log(`edge L1 reading ${JSON.stringify(reading)}`);

    expect(last, JSON.stringify(last)).toMatchObject({ type: 'done', output: { nonce: word } });
    // Written and read in the Worker's `/tmp`: the file as the request's file system held it after the run.
    expect(answered.file).toContain(word);
    expect(reading.toolsCalled).toEqual(expect.arrayContaining(['write', 'read']));
    // The read tool gave the model the nonce back from the file.
    expect(reading.resultsWithTheNonce).toBeGreaterThanOrEqual(1);
    expect(reading.tools).toEqual(['read', 'write', 'edit']);
    // Every request went to fal's chat endpoint on scheme `Key` with the passed key's hash, none on a decoy's.
    expect(reading.requests).toBeGreaterThanOrEqual(3);
    expect(reading.urls).toEqual([
      'POST https://fal.run/openrouter/router/openai/v1/chat/completions',
    ]);
    expect(reading.schemes).toEqual(['Key']);
    expect(reading.onThePassedKey).toBe(reading.requests);
    expect(reading.onADecoy).toBe(0);
    expect(reading.headers).toEqual(
      [
        'accept',
        'authorization',
        'content-type',
        'x-app-fal-disable-fallback',
        'x-session-id',
        ...RUNTIME_HEADERS,
      ].sort(),
    );
    // The decoys were the Worker's to read: `process.env` held each.
    expect(reading.decoysInTheWorker).toEqual(EDGE_DECOYS.map((name) => `${name}: its decoy`));
  } finally {
    await worker.dispose();
  }
});
