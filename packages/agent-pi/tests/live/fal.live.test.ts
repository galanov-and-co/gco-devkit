// fal's media live cases (phase-8-fal-media-and-docs.md, QA L1–L7, moved to P1's jobs): `image()` and `imageTools`
// on the owner's fal key, passed in code with the decoys set. Every request is read from the logging `fetch` (setup.ts), which the fal
// adapter's own `fetch` calls go through. Each case is top-level, named `fal L<n> <what>`, registered with
// `it.skipIf(!live)`. Every job is one image; every case but L1 and L6 runs at the endpoint's lowest quality and
// smallest named size, and those two at the `image-high` row's own quality: L1 proves the row, and a tool's job
// (L6) runs on no other.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';

import type { Run } from '../../../agent/src/agent.js';
import { resetBreaker } from '../../../agent/src/breaker.js';
import { claude } from '../../../agent/src/declarations/claude.js';
import type { LogEvent, RunStreamEvent } from '../../../agent/src/events.js';
import * as presets from '../../../agent/src/tools/presets.js';
import { writeProbe } from '../../../agent/tests/contract/record.js';
import { live } from '../../../agent/tests/contract/suite.js';
import { falKey } from '../../../agent/tests/live/credentials.js';
import { encodePng, isPng, seeded } from '../../../agent/tests/live/png.js';
import {
  DECOYS,
  decoyOf,
  fetched,
  hashOf,
  liveFetch,
  type Fetched,
} from '../../../agent/tests/live/setup.js';
import { createClaudeHarness } from '../../../agent-claude/src/adapter.js';
import { recordingQuery } from '../../../agent-claude/tests/live/claude-query.js';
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

// The core's fixtures: the reference picture, and the fal probes beside its others.
const FIXTURES = join(import.meta.dirname, '../../../agent/tests/fixtures');
const REFERENCE = new Uint8Array(readFileSync(join(FIXTURES, 'reference.png')));
const PROMPT = 'Redraw this scene as a flat paper cut-out, keeping the moon and the hill.';

/** fal's request path for a job, in the owner/alias form the submit returns (`probes/fal-live-report.md` A1). */
const REQUEST_URL = /^https:\/\/queue\.fal\.run\/openai\/gpt-image-2\.5\/requests\/[0-9a-f-]{36}$/;
const INITIATE_URL = 'https://rest.fal.ai/storage/upload/initiate';
const SIGN_URL = 'https://api.fal.ai/v1/storage/files/sign';
const STATUS_URL =
  /^https:\/\/queue\.fal\.run\/openai\/gpt-image-2\.5\/requests\/[0-9a-f-]{36}\/status$/;

async function collect(run: Run): Promise<RunStreamEvent[]> {
  const events: RunStreamEvent[] = [];
  for await (const event of run) events.push(event);
  return events;
}

const ofType = <T extends LogEvent['type']>(logged: readonly LogEvent[], type: T) =>
  logged.filter((event): event is Extract<LogEvent, { type: T }> => event.type === type);

/** No request since `from` carried a decoy, in its URL, its headers or as its key. */
function noDecoy(entries: readonly Fetched[]): void {
  expect(entries.filter((entry) => entry.decoy)).toEqual([]);
  const decoyHashes = DECOYS.map((name) => hashOf(decoyOf(name)));
  expect(
    entries.filter((entry) => entry.hash !== undefined && decoyHashes.includes(entry.hash)),
  ).toEqual([]);
}

/** A queue read of the job: its status URL or its response URL. */
const isRead = (entry: Fetched): boolean =>
  entry.method === 'GET' && (REQUEST_URL.test(entry.url) || STATUS_URL.test(entry.url));

afterEach(() => resetBreaker());

it.skipIf(!live)('fal L1 image() on image-high', async () => {
  const key = falKey();
  const { agent, logged, priced } = falAgent();
  const from = fetched.length;
  const job = await agent.image({
    input: { prompt: PROMPT, images: [REFERENCE], size: SMALL },
    model: 'image-high',
  });
  expect(job.kind).toBe('image');
  expect(job.meta).toMatchObject({
    provider: 'fal',
    endpoint: IMAGE_ENDPOINT,
    category: 'image-high',
  });
  // Answered at the submit: the last request sent then was the submit.
  expect(submitsOf(fetched.slice(from))).toEqual([fetched.at(-1)]);
  const state = await job.wait();
  expect(state, JSON.stringify(state)).toMatchObject({ status: 'finished' });
  if (state.status !== 'finished') return;
  // `image()` from code logs nothing.
  expect(logged).toEqual([]);
  for (const file of state.files) expect(isPng(await file.bytes())).toBe(true);
  const sent = fetched.slice(from);

  // Cost: the result's billable units times the unit price of the one pricing call.
  const pricing = sent.filter(
    (entry) => hostOf(entry) === PRICING_HOST && entry.url.includes('/pricing'),
  );
  expect(pricing.map((entry) => `${entry.method} ${entry.url}`)).toEqual([
    `GET https://${PRICING_HOST}/v1/models/pricing?endpoint_id=${encodeURIComponent(IMAGE_ENDPOINT)}`,
  ]);
  expect(priced).toHaveLength(1);
  const price = (priced[0]!.body as { prices: { unit_price: number; currency: string }[] })
    .prices[0]!;
  const result = sent.find(
    (entry) => entry.method === 'GET' && REQUEST_URL.test(entry.url) && entry.status === 200,
  );
  const units = Number(result?.headers?.['x-fal-billable-units']);
  expect(units).toBeGreaterThan(0);
  expect(state.cost.source).toBe('estimated');
  expect(state.cost.usd).toBeCloseTo(units * price.unit_price, 10);

  // The keyed requests carry the passed key, by its hash, on scheme `Key`; the upload's PUT and the downloads carry
  // no credential; nothing carries a decoy; every request carries the no-fallback header (decision 8).
  const keyed = sent.filter((entry) => entry.scheme !== undefined);
  expect(keyed.filter((entry) => entry.scheme !== 'Key' || entry.hash !== hashOf(key))).toEqual([]);
  expect(sent.filter((entry) => !entry.sent.includes('x-app-fal-disable-fallback'))).toEqual([]);
  noDecoy(sent);
  const submit = submitsOf(sent);
  expect(submit).toHaveLength(1);
  expect(submit[0]!.sent).toEqual([
    'accept',
    'authorization',
    'content-type',
    'x-app-fal-disable-fallback',
  ]);
  // D16: the reference went up once, private and with its lifetime, and the submit carried a link signed for it,
  // with no num_images.
  const initiates = sent.filter((entry) => entry.url === INITIATE_URL);
  expect(initiates).toHaveLength(1);
  expect(initiates[0]!.sent).toContain('x-fal-object-lifecycle-preference');
  expect(sent.filter((entry) => entry.method === 'PUT' && entry.scheme === undefined)).toHaveLength(
    1,
  );
  expect(sent.filter((entry) => entry.url.startsWith(`${SIGN_URL}?url=`))).toHaveLength(1);
  const body = submit[0]!.body as { image_urls?: string[] };
  expect(Object.keys(body)).not.toContain('num_images');
  expect(body.image_urls).toHaveLength(1);
  expect(new URL(body.image_urls![0]!).search).not.toBe('');

  console.log(
    `fal L1 reading ${JSON.stringify({
      endpoint: IMAGE_ENDPOINT,
      quality: 'high',
      size: SMALL,
      requests: sent.map((entry) => `${entry.method} ${hostOf(entry)} ${String(entry.status)}`),
      billableUnits: units,
      unitPrice: price.unit_price,
      currency: price.currency,
      cost: state.cost,
      files: state.files.length,
    })}`,
  );
});

it.skipIf(!live)('fal L2 status and result go to the URLs the submit returned', async () => {
  const { agent } = falAgent();
  const from = fetched.length;
  const job = await agent.image({
    input: { prompt: PROMPT, images: [REFERENCE], size: SMALL },
    model: CHEAP,
  });
  const state = await job.wait();
  expect(state, JSON.stringify(state)).toMatchObject({ status: 'finished' });
  const reads = queueSince(from).filter((entry) => entry.method === 'GET');
  // The owner/alias form, without the endpoint's `/sunburst/edit`.
  expect(reads.length).toBeGreaterThanOrEqual(2);
  expect(reads.filter((entry) => !isRead(entry))).toEqual([]);
  expect(reads.filter((entry) => entry.url.includes('/sunburst/edit'))).toEqual([]);
  expect(reads.at(-1)).toMatchObject({ status: 200 });
  expect(REQUEST_URL.test(reads.at(-1)!.url)).toBe(true);
  console.log(
    `fal L2 reading ${JSON.stringify({
      statusReads: reads.filter((entry) => STATUS_URL.test(entry.url)).length,
      resultReads: reads.filter((entry) => REQUEST_URL.test(entry.url)).length,
      billableUnits: reads.at(-1)!.headers?.['x-fal-billable-units'],
    })}`,
  );
});

it.skipIf(!live)(
  'fal L4 a job is collected by its id in another agent without a second submit',
  async () => {
    const first = falAgent();
    const from = fetched.length;
    const job = await first.agent.image({
      input: { prompt: PROMPT, images: [REFERENCE], size: SMALL },
      model: CHEAP,
    });
    // A fresh agent, as another process would be.
    const second = falAgent();
    const again = second.agent.image.get(job.id);
    expect(again.meta).toMatchObject({
      provider: 'fal',
      endpoint: IMAGE_ENDPOINT,
      providerJobId: job.meta.providerJobId,
    });
    const state = await again.wait();
    expect(state, JSON.stringify(state)).toMatchObject({ status: 'finished' });
    expect(submitsOf(queueSince(from))).toHaveLength(1);
    console.log(
      `fal L4 reading ${JSON.stringify({
        submits: submitsOf(queueSince(from)).length,
        status: state.status,
        cost: state.status === 'in_progress' ? undefined : state.cost,
      })}`,
    );
  },
);

it.skipIf(!live)('fal L5 cancel() sends one cancel; the job ends as fal answers', async () => {
  const { agent } = falAgent();
  const from = fetched.length;
  const job = await agent.image({
    input: { prompt: PROMPT, images: [REFERENCE], size: SMALL },
    model: CHEAP,
  });
  await job.cancel();
  const cancels = queueSince(from).filter((entry) => entry.method === 'PUT');
  expect(cancels).toHaveLength(1);
  expect(cancels[0]!.url).toMatch(/\/cancel$/);
  expect([202, 400]).toContain(cancels[0]!.status);
  const state = await job.wait();
  expect(state.status).not.toBe('in_progress');
  expect(submitsOf(queueSince(from))).toHaveLength(1);
  const kept: { url: string; status: number; headers: Record<string, string>; body: unknown }[] =
    [];
  if (state.status === 'failed') {
    // The read that ended the job: the last answered read of its status or response URL.
    const ending = queueSince(from)
      .filter((entry) => isRead(entry) && entry.status !== undefined)
      .at(-1)!;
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
  console.log(
    `fal L5 reading ${JSON.stringify({
      cancelStatus: cancels[0]!.status,
      status: state.status,
      error: state.status === 'failed' ? state.error : undefined,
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
          'Call the image_create tool exactly once with:',
          `- prompt: "${PROMPT}"`,
          '- images: a list holding the one path of the attached file reference.png, exactly as you were given it',
          `- size: "${SMALL}"`,
          'Then call job_wait with the job_id it returned, until the job is finished.',
          'Then answer with the file path job_wait returned, and nothing else.',
        ].join('\n'),
      },
      { type: 'file', name: 'reference.png', data: REFERENCE },
    ],
    model: { harness: 'claude', id: 'haiku', effort: 'low' },
  });
  const events = await collect(run);
  const last = events.at(-1);
  expect(last, JSON.stringify(last)).toMatchObject({ type: 'done' });
  const calling = ofType(logged, 'tool.calling').filter((e) => e.tool === 'image_create');
  expect(calling).toHaveLength(1);
  const submitted = ofType(logged, 'job.submitted');
  expect(submitted).toHaveLength(1);
  expect(submitted[0]!.sessionId).toBe(calling[0]!.sessionId);
  const finished = ofType(logged, 'job.finished');
  expect(finished).toHaveLength(1);
  expect(finished[0]).toMatchObject({ status: 'finished', jobId: submitted[0]!.jobId });
  const file = finished[0]!.files![0]!;
  expect(isPng(new Uint8Array(readFileSync(file)))).toBe(true);
  // The session's answer names the file the tool gave it.
  expect((last as Extract<RunStreamEvent, { type: 'done' }>).text).toContain(file);
  expect(submitsOf(queueSince(from))).toHaveLength(1);
  noDecoy(fetched.slice(from));
  console.log(
    `fal L6 reading ${JSON.stringify({
      tool: 'image_create',
      sessionId:
        submitted[0]!.sessionId === calling[0]!.sessionId ? 'the calling session' : 'other',
      status: finished[0]!.status,
      cost: finished[0]!.cost,
    })}`,
  );
});

it.skipIf(!live)('fal L7 a wrong key ends auth, sent: false, before any submit', async () => {
  const { agent } = falAgent({}, { apiKey: 'wrong-key-0' });
  const from = fetched.length;
  await expect(
    agent.image({ input: { prompt: PROMPT, images: [REFERENCE], size: SMALL }, model: CHEAP }),
  ).rejects.toMatchObject({ kind: 'auth', sent: false });
  const sent = fetched.slice(from);
  expect(submitsOf(sent)).toEqual([]);
  expect(
    sent.filter((entry) => entry.scheme !== undefined && entry.hash !== hashOf('wrong-key-0')),
  ).toEqual([]);
  console.log(
    `fal L7 reading ${JSON.stringify({ requests: sent.map((entry) => `${entry.method} ${hostOf(entry)} ${String(entry.status)}`) })}`,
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
