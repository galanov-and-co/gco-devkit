// fal's media live cases (phase-8-fal-media-and-docs.md, QA L1–L7): `image()` and `imageTools` on the owner's fal
// key, passed in code with the decoys set. Every request is read from the logging `fetch` (setup.ts), which the fal
// adapter's own `fetch` calls go through. Each case is top-level, named `fal L<n> <what>`, registered with
// `it.skipIf(!live)`. Every job is one image; every case but L1 and L6 runs at the endpoint's lowest quality and
// smallest named size, and those two at the `image-high` row's own quality: L1 proves the row, and a tool's job
// (L6) runs on no other.
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { afterEach, expect, it } from 'vitest';

import { recordingQuery } from './claude-query.js';
import { falKey } from './credentials.js';
import {
  CHEAP,
  falAgent,
  hostOf,
  IMAGE_ENDPOINT,
  PRICING_HOST,
  QUEUE_HOST,
  queueSince,
  SMALL,
  submitsOf,
} from './fal-agent.js';
import { encodePng, isPng, seeded } from './png.js';
import { DECOYS, decoyOf, fetched, hashOf, liveFetch, type Fetched } from './setup.js';
import type { Run } from '../../src/agent.js';
import { resetBreaker } from '../../src/breaker.js';
import type { LogEvent, RunStreamEvent } from '../../src/events.js';
import { createClaudeHarness } from '../../src/harnesses/claude/adapter.js';
import { claude } from '../../src/harnesses/claude/harness.js';
import * as presets from '../../src/tools/presets.js';
import { writeProbe } from '../contract/record.js';
import { live } from '../contract/suite.js';

const FIXTURES = join(import.meta.dirname, '../fixtures');
const REFERENCE = new Uint8Array(readFileSync(join(FIXTURES, 'reference.png')));
const PROMPT = 'Redraw this scene as a flat paper cut-out, keeping the moon and the hill.';

/** fal's request path for a job, in the owner/alias form the submit returns (`probes/fal-live-report.md` A1). */
const REQUEST_URL = /^https:\/\/queue\.fal\.run\/openai\/gpt-image-2\.5\/requests\/[0-9a-f-]{36}$/;

async function collect(run: Run): Promise<RunStreamEvent[]> {
  const events: RunStreamEvent[] = [];
  for await (const event of run) events.push(event);
  return events;
}

const ofType = <T extends LogEvent['type']>(logged: readonly LogEvent[], type: T) =>
  logged.filter((event): event is Extract<LogEvent, { type: T }> => event.type === type);

/** Reads a run's stream until `type` is logged, calls `then`, and reads on to the end. */
async function collectUntil(
  run: Run,
  type: LogEvent['type'],
  then: () => unknown,
): Promise<RunStreamEvent[]> {
  const events: RunStreamEvent[] = [];
  let called = false;
  for await (const event of run) {
    events.push(event);
    if (event.type === type && !called) {
      called = true;
      void then();
    }
  }
  return events;
}

/** No request since `from` carried a decoy, in its URL, its headers or as its key. */
function noDecoy(entries: readonly Fetched[]): void {
  expect(entries.filter((entry) => entry.decoy)).toEqual([]);
  const decoyHashes = DECOYS.map((name) => hashOf(decoyOf(name)));
  expect(
    entries.filter((entry) => entry.hash !== undefined && decoyHashes.includes(entry.hash)),
  ).toEqual([]);
}

afterEach(() => resetBreaker());

it.skipIf(!live)('fal L1 image() on image-high', async () => {
  const key = falKey();
  const { agent, logged, sentAt, priced } = falAgent();
  const from = fetched.length;
  const run = agent.image({
    input: { prompt: PROMPT, images: [REFERENCE], size: SMALL },
    model: 'image-high',
  });
  const events = await collect(run);
  const sent = fetched.slice(from);
  const last = events.at(-1);
  expect(last, JSON.stringify(last)).toMatchObject({ type: 'done' });
  const done = last as Extract<RunStreamEvent, { type: 'done' }>;

  expect(logged.map((event) => event.type)).toEqual([
    'run.started',
    'model.attempted',
    'job.submitted',
    'job.finished',
    'run.stopped',
  ]);
  expect(logged[0]).toMatchObject({ kind: 'media', continued: false });
  expect(logged[1]).toMatchObject({
    outcome: 'ok',
    category: 'image-high',
    harness: 'pi',
    model: IMAGE_ENDPOINT,
    effort: 'high',
  });
  const submitted = ofType(logged, 'job.submitted')[0]!;
  expect(submitted.jobId).not.toBe('');
  expect(submitted.endpoint).toBe(IMAGE_ENDPOINT);
  // Logged before any status request: when it was logged, the one request sent was the submit.
  expect(sent.slice(0, sentAt[2]! - from).map((entry) => entry.method)).toEqual(['POST']);
  expect(logged[3]).toMatchObject({ outcome: 'done', jobId: submitted.jobId });
  expect(logged[4]).toMatchObject({ outcome: 'done' });

  // Each output is a file in the run folder, a PNG.
  const files = done.files ?? [];
  expect(files.length).toBeGreaterThanOrEqual(1);
  expect(ofType(logged, 'job.finished')[0]!.files).toEqual(files);
  for (const file of files) {
    const folder = dirname(file);
    expect([dirname(dirname(folder)), basename(dirname(folder)), basename(folder)]).toEqual([
      tmpdir(),
      'agent',
      run.runId,
    ]);
    expect(isPng(new Uint8Array(readFileSync(file)))).toBe(true);
  }

  // Cost: the result's billable units times the unit price of the one pricing call.
  const pricing = sent.filter((entry) => hostOf(entry) === PRICING_HOST);
  expect(pricing.map((entry) => `${entry.method} ${entry.url}`)).toEqual([
    `GET https://${PRICING_HOST}/v1/models/pricing?endpoint_id=${encodeURIComponent(IMAGE_ENDPOINT)}`,
  ]);
  expect(priced).toHaveLength(1);
  const price = (priced[0]!.body as { prices: { unit_price: number; currency: string }[] })
    .prices[0]!;
  const result = sent.find(
    (entry) =>
      entry.method === 'GET' && entry.url === submitted.responseUrl && entry.status === 200,
  );
  const units = Number(result?.headers?.['x-fal-billable-units']);
  expect(units).toBeGreaterThan(0);
  expect(done.cost.source).toBe('estimated');
  expect(done.cost.usd).toBeCloseTo(units * price.unit_price, 10);
  expect(ofType(logged, 'job.finished')[0]!.cost).toEqual(done.cost);

  // Every request to fal's queue and its pricing API carries the passed key, by its hash, on scheme `Key`; the
  // output's download, a public URL on another host, carries no credential; nothing carries a decoy.
  const toFal = sent.filter((entry) => [QUEUE_HOST, PRICING_HOST].includes(hostOf(entry)));
  const downloads = sent.filter((entry) => !toFal.includes(entry));
  expect(toFal.filter((entry) => entry.scheme !== 'Key' || entry.hash !== hashOf(key))).toEqual([]);
  expect(downloads.length).toBe(files.length);
  expect(downloads.filter((entry) => entry.scheme !== undefined)).toEqual([]);
  noDecoy(sent);
  // The headers each kind of request carries, by name.
  const submit = submitsOf(sent);
  expect(submit).toHaveLength(1);
  expect(submit[0]!.sent).toEqual(['accept', 'authorization', 'content-type']);
  expect([
    ...new Set(toFal.filter((entry) => entry.method === 'GET').map((e) => e.sent.join())),
  ]).toEqual(['accept,authorization']);
  expect([...new Set(downloads.map((entry) => entry.sent.join()))]).toEqual(['']);

  console.log(
    `fal L1 reading ${JSON.stringify({
      endpoint: IMAGE_ENDPOINT,
      quality: 'high',
      size: SMALL,
      requests: sent.map((entry) => `${entry.method} ${hostOf(entry)} ${String(entry.status)}`),
      billableUnits: units,
      unitPrice: price.unit_price,
      currency: price.currency,
      cost: done.cost,
      files: files.length,
      downloadHosts: [...new Set(downloads.map(hostOf))],
    })}`,
  );
});

it.skipIf(!live)('fal L2 status and result go to the URLs the submit returned', async () => {
  const { agent, logged } = falAgent();
  const from = fetched.length;
  const events = await collect(
    agent.image({ input: { prompt: PROMPT, images: [REFERENCE], size: SMALL }, model: CHEAP }),
  );
  const last = events.at(-1);
  expect(last, JSON.stringify(last)).toMatchObject({ type: 'done' });
  const submitted = ofType(logged, 'job.submitted')[0]!;
  const reads = queueSince(from).filter((entry) => entry.method === 'GET');
  // The owner/alias form, without the endpoint's `/sunburst/edit`.
  expect(submitted.responseUrl).toMatch(REQUEST_URL);
  expect(submitted.statusUrl).toBe(`${submitted.responseUrl}/status`);
  expect(submitted.cancelUrl).toBe(`${submitted.responseUrl}/cancel`);
  expect(reads.length).toBeGreaterThanOrEqual(2);
  expect(
    reads.filter((entry) => ![submitted.statusUrl, submitted.responseUrl].includes(entry.url)),
  ).toEqual([]);
  expect(reads.filter((entry) => entry.url.includes('/sunburst/edit'))).toEqual([]);
  expect(reads.at(-1)).toMatchObject({ url: submitted.responseUrl, status: 200 });
  const files = (last as Extract<RunStreamEvent, { type: 'done' }>).files ?? [];
  expect(files.length).toBeGreaterThanOrEqual(1);
  const units = reads.at(-1)!.headers?.['x-fal-billable-units'];
  console.log(
    `fal L2 reading ${JSON.stringify({
      statusReads: reads.filter((entry) => entry.url === submitted.statusUrl).length,
      statusStatuses: [
        ...new Set(reads.filter((e) => e.url === submitted.statusUrl).map((e) => e.status)),
      ],
      resultReads: reads.filter((entry) => entry.url === submitted.responseUrl).length,
      billableUnits: units,
      files: files.length,
    })}`,
  );
});

it.skipIf(!live)('fal L4 a killed run is continued without a second submit', async () => {
  const first = falAgent();
  const from = fetched.length;
  const run = first.agent.image({
    input: { prompt: PROMPT, images: [REFERENCE], size: SMALL },
    model: CHEAP,
  });
  const killed = await collectUntil(run, 'job.submitted', () => run.kill());
  expect(killed.at(-1)).toMatchObject({ type: 'error', kind: 'aborted' });
  expect(ofType(first.logged, 'job.submitted')).toHaveLength(1);
  expect(ofType(first.logged, 'job.finished')).toEqual([]);
  expect(first.logged.at(-1)).toMatchObject({ type: 'run.stopped', outcome: 'killed' });
  // A kill sends no cancel.
  expect(queueSince(from).filter((entry) => entry.method === 'PUT')).toEqual([]);

  // A fresh agent over the same event log directory, as another process would be.
  const second = falAgent();
  const events = await collect(second.agent.image({ runId: run.runId }));
  const last = events.at(-1);
  expect(last, JSON.stringify(last)).toMatchObject({ type: 'done' });
  expect(second.logged[0]).toMatchObject({ type: 'run.started', kind: 'media', continued: true });
  const finished = ofType(second.logged, 'job.finished');
  expect(finished).toHaveLength(1);
  expect(finished[0]).toMatchObject({
    outcome: 'done',
    jobId: ofType(first.logged, 'job.submitted')[0]!.jobId,
  });
  expect(ofType(second.logged, 'job.submitted')).toEqual([]);
  expect(submitsOf(queueSince(from))).toHaveLength(1);
  console.log(
    `fal L4 reading ${JSON.stringify({
      submits: submitsOf(queueSince(from)).length,
      finished: finished[0]!.outcome,
      files: finished[0]!.files.length,
      cost: finished[0]!.cost,
    })}`,
  );
});

it.skipIf(!live)('fal L5 a stopped run sends one cancel and is continued', async () => {
  const first = falAgent();
  const from = fetched.length;
  const run = first.agent.image({
    input: { prompt: PROMPT, images: [REFERENCE], size: SMALL },
    model: CHEAP,
  });
  const stopped = await collectUntil(run, 'job.submitted', () => run.stop());
  const submitted = ofType(first.logged, 'job.submitted')[0]!;
  expect(stopped.at(-1)).toMatchObject({ type: 'error', kind: 'aborted' });
  expect(first.logged.at(-1)).toMatchObject({ type: 'run.stopped', outcome: 'stopped' });
  expect(ofType(first.logged, 'job.finished')).toEqual([]);
  const cancels = queueSince(from).filter((entry) => entry.method === 'PUT');
  expect(cancels.map((entry) => entry.url)).toEqual([submitted.cancelUrl]);
  expect([202, 400]).toContain(cancels[0]!.status);

  const second = falAgent();
  const kept: { url: string; status: number; headers: Record<string, string>; body: unknown }[] =
    [];
  const events = await collect(second.agent.image({ runId: run.runId }));
  const finished = ofType(second.logged, 'job.finished');
  expect(finished).toHaveLength(1);
  expect(finished[0]!.jobId).toBe(submitted.jobId);
  expect(submitsOf(queueSince(from))).toHaveLength(1);
  expect(queueSince(from).filter((entry) => entry.method === 'PUT')).toHaveLength(1);
  const outcome = finished[0]!;
  const branch =
    outcome.outcome === 'done'
      ? 'the job completed in spite of the cancel'
      : `the cancel took effect: ${outcome.error?.kind ?? 'no kind'}`;
  if (outcome.outcome === 'done') {
    expect(events.at(-1)).toMatchObject({ type: 'done' });
    expect(outcome.files.length).toBeGreaterThanOrEqual(1);
  } else {
    expect(events.at(-1)).toMatchObject({ type: 'error', kind: outcome.error?.kind });
    // The read that ended the job: the last answered read of its status or response URL.
    const ending = queueSince(from)
      .filter((entry) => entry.method === 'GET' && entry.status !== undefined)
      .at(-1)!;
    const bodyless = /60 s|without a reply/.test(outcome.error?.message ?? '');
    if (!bodyless) {
      const reread = await fetch(ending.url, {
        headers: { Authorization: `Key ${falKey()}`, Accept: 'application/json' },
      });
      kept.push({
        url: ending.url,
        status: reread.status,
        headers: Object.fromEntries(
          ['content-type', 'x-fal-billable-units']
            .map((name) => [name, reread.headers.get(name)] as const)
            .filter((pair): pair is [string, string] => pair[1] !== null),
        ),
        body: await reread.json().catch(() => undefined),
      });
      const written = writeProbe({
        adapter: '',
        name: 'fal-cancelled-result',
        dir: FIXTURES,
        probe: {
          source: 'live',
          vendor: 'fal queue',
          case: 'fal L5: the read that ended a job whose cancel took effect',
          loggedStatus: ending.status,
          read: kept[0],
        },
        liveKeys: [falKey()],
      });
      expect(written, JSON.stringify(written)).toMatchObject({ written: true });
    }
  }
  console.log(
    `fal L5 reading ${JSON.stringify({
      cancelStatus: cancels[0]!.status,
      branch,
      outcome: outcome.outcome,
      error: outcome.error,
      files: outcome.files.length,
      cost: outcome.cost,
      fixtureWritten: kept.length > 0,
    })}`,
  );
});

it.skipIf(!live)('fal L6 a Claude session generates an image with imageTools', async () => {
  const { agent, logged } = falAgent(
    { tools: [presets.imageTools] },
    {
      others: [
        { declaration: claude, factory: createClaudeHarness({ query: recordingQuery().query }) },
      ],
    },
  );
  const from = fetched.length;
  const run = agent.run({
    input: [
      {
        type: 'text',
        text: [
          'Call the generate_image tool exactly once with:',
          `- prompt: "${PROMPT}"`,
          '- images: a list holding the one path of the attached file reference.png, exactly as you were given it',
          `- size: "${SMALL}"`,
          'Then answer with the file path the tool returned, and nothing else.',
        ].join('\n'),
      },
      { type: 'file', name: 'reference.png', data: REFERENCE },
    ],
    model: { harness: 'claude', id: 'haiku', effort: 'low' },
  });
  const events = await collect(run);
  const last = events.at(-1);
  expect(last, JSON.stringify(last)).toMatchObject({ type: 'done' });
  const calling = ofType(logged, 'tool.calling').filter((e) => e.tool === 'generate_image');
  expect(calling).toHaveLength(1);
  expect(ofType(logged, 'tool.called').find((e) => e.callId === calling[0]!.callId)).toMatchObject({
    ok: true,
  });
  const submitted = ofType(logged, 'job.submitted');
  expect(submitted).toHaveLength(1);
  expect(submitted[0]!.sessionId).toBe(calling[0]!.sessionId);
  const finished = ofType(logged, 'job.finished');
  expect(finished).toHaveLength(1);
  expect(finished[0]).toMatchObject({ outcome: 'done', jobId: submitted[0]!.jobId });
  const file = finished[0]!.files[0]!;
  expect(isPng(new Uint8Array(readFileSync(file)))).toBe(true);
  // The session's answer names the file the tool gave it.
  expect((last as Extract<RunStreamEvent, { type: 'done' }>).text).toContain(file);
  expect(submitsOf(queueSince(from))).toHaveLength(1);
  noDecoy(fetched.slice(from));
  console.log(
    `fal L6 reading ${JSON.stringify({
      tool: 'generate_image',
      sessionId:
        submitted[0]!.sessionId === calling[0]!.sessionId ? 'the calling session' : 'other',
      outcome: finished[0]!.outcome,
      cost: finished[0]!.cost,
      answerNamesTheFile: true,
    })}`,
  );
});

it.skipIf(!live)('fal L7 a wrong key ends auth after one submit', async () => {
  const { agent, logged } = falAgent({}, { apiKey: 'wrong-key-0' });
  const from = fetched.length;
  const events = await collect(
    agent.image({ input: { prompt: PROMPT, images: [REFERENCE], size: SMALL }, model: CHEAP }),
  );
  expect(events.at(-1)).toMatchObject({ type: 'error', kind: 'auth' });
  const sent = fetched.slice(from);
  expect(submitsOf(sent)).toHaveLength(1);
  expect(sent).toHaveLength(1);
  expect(sent[0]!.hash).toBe(hashOf('wrong-key-0'));
  expect(ofType(logged, 'job.submitted')).toEqual([]);
  expect(ofType(logged, 'model.attempted')).toMatchObject([
    { outcome: 'error', error: { kind: 'auth' } },
  ]);
  console.log(
    `fal L7 reading ${JSON.stringify({ status: sent[0]!.status, error: events.at(-1) })}`,
  );
});

/**
 * The size check's reference image: 1086 × 1448, the size of the story pipeline's style plates, with noise over its
 * first rows so that the file is larger than the largest plate the pipeline holds (2,678,454 bytes on 2026-10-07)
 * and no smaller for being drawn by a test. The same bytes on every run.
 */
function sizeCheckImage(): Uint8Array {
  const random = seeded(8);
  const noise = (): number => Math.floor(random() * 256);
  return encodePng(
    { width: 1086, height: 1448 },
    (_x, y) => (y < 950 ? [noise(), noise(), noise()] : [40, 60, 90]),
    1,
  );
}

// The data-URI size check (step 3): no package code, a bare `fetch` on the logging wrapper, so the reading is fal's
// own answer to a reference image of the story pipeline's size sent in `image_urls` as a data URI.
it.skipIf(!live)(
  'fal L3 a reference image of the story pipeline’s size goes as a data URI',
  async () => {
    const image = sizeCheckImage();
    const uri = `data:image/png;base64,${Buffer.from(image).toString('base64')}`;
    const headers = { Authorization: `Key ${falKey()}`, Accept: 'application/json' };
    const from = fetched.length;
    const submit = await liveFetch(`https://${QUEUE_HOST}/${IMAGE_ENDPOINT}`, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        prompt: 'Redraw the lower, plain part of this image as a calm night sea.',
        image_urls: [uri],
        quality: 'low',
        image_size: SMALL,
        num_images: 1,
      }),
    });
    const submitText = await submit.text();
    const size = { bytes: image.length, dataUriChars: uri.length, width: 1086, height: 1448 };
    console.log(`fal L3 submit ${JSON.stringify({ ...size, status: submit.status })}`);
    // A 413 or a 422 here is the reading that adds the upload route (step 3).
    expect(submit.status, `${JSON.stringify(size)} ${submitText.slice(0, 600)}`).toBe(200);
    const job = JSON.parse(submitText) as { status_url: string; response_url: string };
    const statuses: string[] = [];
    for (let read = 0; read < 280 && statuses.at(-1) !== 'COMPLETED'; read++) {
      if (read > 0) await new Promise((resolve) => setTimeout(resolve, 1000));
      const reply = await liveFetch(job.status_url, { headers });
      statuses.push(((await reply.json()) as { status?: string }).status ?? `HTTP ${reply.status}`);
    }
    expect(statuses.at(-1)).toBe('COMPLETED');
    const result = await liveFetch(job.response_url, { headers });
    const resultText = await result.text();
    expect(result.status, resultText.slice(0, 600)).toBe(200);
    const images = (JSON.parse(resultText) as { images?: { url: string }[] }).images ?? [];
    expect(images.length).toBeGreaterThanOrEqual(1);
    const output = new Uint8Array(await (await liveFetch(images[0]!.url)).arrayBuffer());
    expect(isPng(output)).toBe(true);
    expect(submitsOf(queueSince(from))).toHaveLength(1);
    console.log(
      `fal L3 reading ${JSON.stringify({
        ...size,
        submitStatus: submit.status,
        statuses: [...new Set(statuses)],
        resultStatus: result.status,
        billableUnits: result.headers.get('x-fal-billable-units'),
        files: images.length,
        outputBytes: output.length,
        branch: 'the data URI was accepted; no upload route',
      })}`,
    );
  },
);
