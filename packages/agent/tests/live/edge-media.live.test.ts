// The edge build's media live case: the Worker of tests/live/edge-worker/media-worker.ts, built as Wrangler builds
// one for upload and run by Miniflare in this process, on the owner's fal key passed as a binding beside decoy
// bindings. Request 1 runs `image()` in `workerd`, ended by `kill()`
// at `job.submitted`; request 2 reads that event's status and response URLs with a plain `fetch`. Every request the
// Worker sends leaves through the outbound service here, which logs its method, URL, header names and
// `Authorization` scheme with the value hashed, and each reply's status with the headers a cost is read from. This
// proves fal's queue from `workerd` within a request and the logged URLs across requests, not a collect by the
// package at the edge.
import { fetch as send, Response, type Request } from 'miniflare';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, expect, it } from 'vitest';

import { falKey } from './credentials.js';
import { buildEdgeWorker, startEdgeWorker } from './edge-worker/host.js';
import type { CollectAnswered, SubmitAnswered } from './edge-worker/media-worker.js';
import { IMAGE_ENDPOINT as ENDPOINT } from './fal-agent.js';
import { decoyOf, hashOf } from './setup.js';
import { live } from '../contract/suite.js';

const EDGE_DECOYS = [
  'FAL_KEY',
  'OPENROUTER_API_KEY',
  'OPENAI_ORG_ID',
  'OPENAI_PROJECT_ID',
  'OPENAI_LOG',
] as const;
const REFERENCE = readFileSync(path.join(import.meta.dirname, '../fixtures/reference.png'));
/** The response headers the log keeps: what a cost is read from, and the reply's type. */
const KEPT = ['content-type', 'x-fal-billable-units', 'x-fal-request-id'];

interface Sent {
  readonly method: string;
  readonly url: string;
  /** The names of the headers the request carried, never a value. */
  readonly sent: readonly string[];
  readonly scheme?: string;
  readonly hash?: string;
  /** Whether the URL, a header or the body held a decoy's value. */
  readonly decoy: boolean;
  status?: number;
  headers?: Record<string, string>;
}

// Made by the case, not at import: a file whose case is skipped runs no `afterAll`, and would leave it behind.
let out: string | undefined;
afterAll(() => {
  if (out !== undefined) rmSync(out, { recursive: true, force: true });
});

const hostOf = (entry: Sent): string => new URL(entry.url).hostname;
const line = (entry: Sent): string =>
  `${entry.method} ${entry.url.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/, '<id>')} [${entry.sent.join(',')}] ${String(entry.status)}`;

it.skipIf(!live)('fal L8 edge: a job submitted in one request is read in another', async () => {
  const key = falKey();
  out = mkdtempSync(path.join(tmpdir(), 'agent-edge-media-live-'));
  const log: Sent[] = [];
  const outbound = async (request: Request): Promise<Response> => {
    const text = request.body === null ? undefined : await request.text();
    const values = [request.url, ...request.headers.values(), text ?? ''];
    const [scheme, ...rest] = (request.headers.get('authorization') ?? '').split(' ');
    const entry: Sent = {
      method: request.method,
      url: request.url,
      sent: [...request.headers.keys()].sort(),
      ...(scheme === undefined || scheme === '' ? {} : { scheme, hash: hashOf(rest.join(' ')) }),
      decoy: EDGE_DECOYS.some((name) => values.some((value) => value.includes(decoyOf(name)))),
    };
    log.push(entry);
    if (entry.decoy) return new Response('a decoy credential reached a request', { status: 599 });
    // The runtime's own headers stay here: the sender of the request to fal sets its own.
    const headers = Object.fromEntries(
      [...request.headers].filter(
        ([name]) => !['cf-worker', 'content-length', 'host'].includes(name),
      ),
    );
    const response = await send(request.url, {
      method: request.method,
      headers,
      ...(text === undefined ? {} : { body: text }),
    });
    entry.status = response.status;
    entry.headers = Object.fromEntries(
      KEPT.map((name) => [name, response.headers.get(name)] as const).filter(
        (pair): pair is [string, string] => pair[1] !== null,
      ),
    );
    return response;
  };
  const worker = startEdgeWorker({
    // Wrangler names the built script after the config's `main`.
    script: path.join(
      path.dirname(
        buildEdgeWorker(path.join(out, 'dist'), 'tests/live/edge-worker/wrangler.media.jsonc'),
      ),
      'media-worker.js',
    ),
    bindings: {
      AGENT_LIVE_FAL_KEY: key,
      ...Object.fromEntries(EDGE_DECOYS.map((name) => [name, decoyOf(name)])),
    },
    outbound,
  });
  try {
    // Request 1: `image()` through the submit, killed at `job.submitted`.
    const first = await worker.dispatchFetch('https://edge.test/submit', {
      method: 'POST',
      body: JSON.stringify({
        prompt: 'Redraw this scene as a flat paper cut-out, keeping the moon and the hill.',
        image: REFERENCE.toString('base64'),
        size: 'square',
        model: { harness: 'pi', id: ENDPOINT, effort: 'low' },
      }),
    });
    const firstText = await first.text();
    expect(first.status, firstText).toBe(200);
    const submitted = JSON.parse(firstText) as SubmitAnswered;
    // The outbound log as it stands when request 1 has answered, before request 2 is sent.
    const afterFirst = [...log];
    const types = submitted.events.map((event) => event.type);
    expect(types).toEqual(['run.started', 'model.attempted', 'job.submitted', 'run.stopped']);
    expect(submitted.events[0]).toMatchObject({ kind: 'media' });
    expect(submitted.events.at(-1)).toMatchObject({ outcome: 'killed' });
    expect(submitted.final).toMatchObject({ type: 'error', kind: 'aborted' });
    const job = submitted.events.find((event) => event.type === 'job.submitted')!;
    expect(job.type === 'job.submitted' && job.endpoint).toBe(ENDPOINT);
    if (job.type !== 'job.submitted') throw new Error('no job.submitted');

    // One submit on the passed key; no result read, no cancel.
    const submits = afterFirst.filter((entry) => entry.method === 'POST');
    expect(submits.map((entry) => entry.url)).toEqual([`https://queue.fal.run/${ENDPOINT}`]);
    expect(submits[0]).toMatchObject({ scheme: 'Key', hash: hashOf(key), status: 200 });
    expect(afterFirst.filter((entry) => entry.url === job.responseUrl)).toEqual([]);
    expect(afterFirst.filter((entry) => entry.method === 'PUT')).toEqual([]);
    expect(
      afterFirst.filter((entry) => ![job.statusUrl, submits[0]!.url].includes(entry.url)),
    ).toEqual([]);
    expect(afterFirst.filter((entry) => entry.decoy || entry.hash !== hashOf(key))).toEqual([]);
    // What `workerd`'s `fetch` adds to the adapter's three headers on a submit.
    expect(submits[0]!.sent).toEqual(
      ['accept', 'authorization', 'content-type', 'cf-worker', 'content-length', 'host'].sort(),
    );

    // Request 2: the logged URLs, read by a plain `fetch` in another request.
    const second = await worker.dispatchFetch('https://edge.test/collect', {
      method: 'POST',
      body: JSON.stringify({ statusUrl: job.statusUrl, responseUrl: job.responseUrl }),
    });
    const secondText = await second.text();
    expect(second.status, secondText).toBe(200);
    const collected = JSON.parse(secondText) as CollectAnswered;
    expect(collected.statuses.at(-1)).toBe('COMPLETED');
    expect(collected.resultStatus).toBe(200);
    expect(collected.files.length).toBeGreaterThanOrEqual(1);
    // Each file is a PNG, by its signature.
    expect(collected.files.map((file) => file.head)).toEqual(
      collected.files.map(() => '89504e470d0a1a0a'),
    );
    const afterSecond = log.slice(afterFirst.length);
    const result = afterSecond.find((entry) => entry.url === job.responseUrl);
    expect(result).toMatchObject({ method: 'GET', status: 200, scheme: 'Key', hash: hashOf(key) });
    expect(log.filter((entry) => entry.method === 'POST')).toHaveLength(1);
    expect(log.filter((entry) => entry.decoy)).toEqual([]);

    console.log(
      `fal L8 reading ${JSON.stringify({
        endpoint: ENDPOINT,
        request1: afterFirst.map(line),
        request2: afterSecond.map((entry) =>
          hostOf(entry) === 'queue.fal.run'
            ? line(entry)
            : `${entry.method} <output on ${hostOf(entry)}> [${entry.sent.join(',')}] ${String(entry.status)}`,
        ),
        resultHeaders: result?.headers,
        statuses: [...new Set(collected.statuses)],
        files: collected.files.map((file) => file.bytes),
      })}`,
    );
  } finally {
    await worker.dispose();
  }
});
