// The edge build's media live case: the Worker of tests/live/edge-worker/media-worker.ts, built as Wrangler builds
// one for upload and run by Miniflare in this process, on the owner's fal key passed as a binding beside decoy
// bindings. Request 1 runs `image()` in `workerd` twice on the same reference bytes: one private upload, its file found
// again by its SHA-256 on Web Crypto, and a link signed for each submit (P3, D16 (b)); each call answers its job's id
// the moment fal accepted it. Request 2 reads the first job once by its id, `status()`; requests 3 and 4 collect each
// job by `image.get(id)` and `wait()`, and read each file's bytes. Request 5 runs `image()` on a link, the first job's
// output, which passes as it is with no upload, and request 6 collects that job. Every request the Worker sends leaves
// through the outbound service here, which logs its method, URL, header names and `Authorization` scheme with the
// value hashed, and each reply's status with the headers a cost is read from. A link fal handed out is never logged:
// a line names its host alone.
import { fetch as send, Response, type Request } from 'miniflare';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, expect, it } from 'vitest';

import { live } from '../../../agent/tests/contract/suite.js';
import { falKey } from '../../../agent/tests/live/credentials.js';
import { decoyOf, hashOf } from '../../../agent/tests/live/setup.js';
import { buildEdgeWorker, startEdgeWorker } from './edge-worker/host.js';
import type {
  CollectAnswered,
  StatusAnswered,
  SubmitAnswered,
  SubmitAsked,
} from './edge-worker/media-worker.js';
import { IMAGE_ENDPOINT as ENDPOINT } from './fal-agent.js';

const EDGE_DECOYS = [
  'FAL_KEY',
  'OPENROUTER_API_KEY',
  'OPENAI_ORG_ID',
  'OPENAI_PROJECT_ID',
  'OPENAI_LOG',
] as const;
const REFERENCE = readFileSync(
  path.join(import.meta.dirname, '../../../agent/tests/fixtures/reference.png'),
);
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
/** fal's API: the hosts the key goes to. Any other URL is a link fal handed out, logged by its host alone. */
const KEYED = ['queue.fal.run', 'rest.fal.ai', 'api.fal.ai'];
const line = (entry: Sent): string =>
  KEYED.includes(hostOf(entry))
    ? `${entry.method} ${entry.url.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/, '<id>').replace(/\?url=.*$/, '?url=<file>')} [${entry.sent.join(',')}] ${String(entry.status)}`
    : `${entry.method} <${hostOf(entry)}> [${entry.sent.join(',')}] ${String(entry.status)}`;
const PNG_HEAD = '89504e470d0a1a0a';
const INITIATE = 'https://rest.fal.ai/storage/upload/initiate';
const SIGN = 'https://api.fal.ai/v1/storage/files/sign?url=';

it.skipIf(!live)(
  'fal L8 edge: jobs on bytes and on a link, each read and collected by its id in another request',
  async () => {
    const key = falKey();
    out = mkdtempSync(path.join(tmpdir(), 'agent-edge-media-live-'));
    const log: Sent[] = [];
    const outbound = async (request: Request): Promise<Response> => {
      // The upload's PUT carries bytes: the body is passed on as bytes, never decoded and encoded again.
      const body = request.body === null ? undefined : new Uint8Array(await request.arrayBuffer());
      const text = body === undefined ? '' : new TextDecoder().decode(body);
      const values = [request.url, ...request.headers.values(), text];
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
        ...(body === undefined ? {} : { body }),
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
    const call = async <T>(route: string, asked: object): Promise<{ answer: T; ms: number }> => {
      const at = Date.now();
      const response = await worker.dispatchFetch(`https://edge.test/${route}`, {
        method: 'POST',
        body: JSON.stringify(asked),
      });
      const text = await response.text();
      expect(response.status, text).toBe(200);
      return { answer: JSON.parse(text) as T, ms: Date.now() - at };
    };
    const asked: Omit<SubmitAsked, 'image' | 'link'> = {
      prompt: 'Redraw this scene as a flat paper cut-out, keeping the moon and the hill.',
      size: 'square',
      model: { harness: 'pi', id: ENDPOINT, effort: 'low' },
    };
    const isSubmit = (entry: Sent): boolean =>
      entry.method === 'POST' && entry.url === `https://queue.fal.run/${ENDPOINT}`;
    const readings: Record<string, unknown> = {};
    try {
      // Request 1: two jobs on the same bytes, one after another.
      const first = await call<SubmitAnswered>('submit', {
        ...asked,
        image: REFERENCE.toString('base64'),
        count: 2,
      });
      const afterFirst = [...log];
      expect(first.answer.events).toEqual([]);
      expect(first.answer.jobs).toHaveLength(2);
      for (const job of first.answer.jobs)
        expect(job.meta).toMatchObject({ provider: 'fal', endpoint: ENDPOINT });
      // One private upload, found again for the second job; a link signed for each submit; nothing read.
      const steps = afterFirst.map((entry) =>
        entry.url === INITIATE
          ? 'initiate'
          : entry.url.startsWith(SIGN)
            ? 'sign'
            : isSubmit(entry)
              ? 'submit'
              : `${entry.method} ${KEYED.includes(hostOf(entry)) ? hostOf(entry) : 'link'}`,
      );
      expect(steps).toEqual(['initiate', 'PUT link', 'sign', 'submit', 'sign', 'submit']);
      expect(afterFirst.map((entry) => entry.status)).toEqual([200, 200, 200, 200, 200, 200]);
      const initiate = afterFirst[0]!;
      expect(initiate.sent).toContain('x-fal-object-lifecycle-preference');
      // The key went to fal's API only; the upload's PUT carried none.
      for (const entry of afterFirst) {
        if (KEYED.includes(hostOf(entry)))
          expect(entry).toMatchObject({ scheme: 'Key', hash: hashOf(key) });
        else expect(entry.scheme).toBeUndefined();
      }
      readings['request1'] = { ms: first.ms, requests: afterFirst.map(line) };

      // Request 2: the first job read once by its id.
      const [jobA, jobB] = first.answer.jobs as [
        SubmitAnswered['jobs'][0],
        SubmitAnswered['jobs'][0],
      ];
      const from2 = log.length;
      const read = await call<StatusAnswered>('status', { id: jobA.id });
      expect(['in_progress', 'finished']).toContain(read.answer.status);
      expect(log.slice(from2).filter(isSubmit)).toEqual([]);
      readings['request2'] = {
        ms: read.ms,
        status: read.answer.status,
        requests: log.slice(from2).map(line),
      };

      // Requests 3 and 4: each job collected by its id, its files read.
      const collected: CollectAnswered[] = [];
      for (const [n, job] of [jobA, jobB].entries()) {
        const from = log.length;
        const got = await call<CollectAnswered>('collect', { id: job.id });
        expect(got.answer.status, JSON.stringify(got.answer)).toBe('finished');
        expect(got.answer.files.length).toBeGreaterThanOrEqual(1);
        expect(got.answer.files.map((file) => file.head)).toEqual(
          got.answer.files.map(() => PNG_HEAD),
        );
        expect(log.slice(from).filter(isSubmit)).toEqual([]);
        collected.push(got.answer);
        readings[`request${String(n + 3)}`] = {
          ms: got.ms,
          requests: log.slice(from).map(line),
          cost: got.answer.cost,
          files: got.answer.files.map((file) => file.bytes),
        };
      }

      // Request 5: a job on a link, the first job's output: no upload and no sign, the link as it is.
      const from5 = log.length;
      const linked = await call<SubmitAnswered>('submit', {
        ...asked,
        link: collected[0]!.files[0]!.url,
      });
      expect(linked.answer.jobs).toHaveLength(1);
      expect(log.slice(from5).map((entry) => (isSubmit(entry) ? 'submit' : entry.url))).toEqual([
        'submit',
      ]);
      readings['request5'] = { ms: linked.ms, requests: log.slice(from5).map(line) };

      // Request 6: that job collected by its id.
      const from6 = log.length;
      const third = await call<CollectAnswered>('collect', { id: linked.answer.jobs[0]!.id });
      expect(third.answer.status, JSON.stringify(third.answer)).toBe('finished');
      expect(third.answer.files.map((file) => file.head)).toEqual(
        third.answer.files.map(() => PNG_HEAD),
      );
      readings['request6'] = {
        ms: third.ms,
        requests: log.slice(from6).map(line),
        cost: third.answer.cost,
        files: third.answer.files.map((file) => file.bytes),
      };

      // Three submits in all, no decoy anywhere.
      expect(log.filter(isSubmit)).toHaveLength(3);
      expect(log.filter((entry) => entry.decoy)).toEqual([]);
      console.log(`fal L8 reading ${JSON.stringify({ endpoint: ENDPOINT, ...readings })}`);
    } finally {
      await worker.dispose();
    }
  },
);
