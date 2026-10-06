// imageTools (src/tools/presets.ts): `generate_image`, a tool of ours that submits one image job on the agent's
// image provider, blocks until the job finishes and answers with the files' paths. Its job events carry the calling
// session's id. The provider is fal's on a `fetch` double (tests/fake/fal-queue.ts), under a test provider id.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import type { RoutingTable } from '../../src/contracts.js';
import type { LogEvent } from '../../src/events.js';
import { createFalMedia } from '../../src/providers/fal/media.js';
import { createAgent, imageTools as exported } from '../../src/server.js';
import { imageTools } from '../../src/tools/presets.js';
import { collect, fakeSetup, final, parsed, reading, waitFor } from '../fake/agent.js';
import {
  ENDPOINT,
  JOB,
  PIXEL,
  bare,
  falDouble,
  probe,
  type FalDouble,
  type Script,
} from '../fake/fal-queue.js';
import { fakeDeclaration } from '../fake/harness.js';
import { fakeTable } from '../fake/registry.js';
import { usage, type FakeStep } from '../fake/script.js';

const KEY = 'key-of-the-agent';
const talker = fakeDeclaration({ id: 'fake-a' });
const keyed = fakeDeclaration({ id: 'fake-k', auth: ['apiKey'], textProtocols: ['openai-chat'] });
const TABLE: RoutingTable = {
  review: fakeTable['review']!,
  'image-high': {
    kind: 'media',
    cells: [{ harness: 'fake-k', model: ENDPOINT, effort: 'high', priority: 0 }],
  },
};

const dirs: string[] = [];
function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), 'agent-image-tools-'));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const ofType = <T extends LogEvent['type']>(logged: readonly LogEvent[], type: T) =>
  logged.filter((event): event is Extract<LogEvent, { type: T }> => event.type === type);

/** An agent whose `fake-a` session calls `generate_image` with `args`, beside `fake-k` on the image provider. */
function setup(double: FalDouble, args: unknown, after: FakeStep[] = []) {
  const tmpRoot = scratch();
  const made = fakeSetup({
    harnesses: [
      {
        declaration: talker,
        attempts: [
          {
            turns: [
              [
                { type: 'toolCall', name: 'generate_image', args },
                ...after,
                {
                  type: 'turnEnd',
                  text: 'drawn',
                  usage: usage(10, 5),
                  cost: { usd: 0.01, source: 'estimated' },
                },
              ],
            ],
          },
        ],
      },
      { declaration: keyed, attempts: [], auth: { provider: 'test-media', apiKey: KEY } },
    ],
    table: TABLE,
    media: { 'test-media': () => createFalMedia({ fetch: double.fetch }) },
    config: { tools: [imageTools] },
    internals: { tmpRoot },
  });
  const run = (): ReturnType<typeof made.agent.run> =>
    made.agent.run({ input: 'draw', model: { harness: 'fake-a', id: 'fake-model' } });
  return { ...made, run, tmpRoot };
}

describe('imageTools', () => {
  it('is one set that needs a provider serving images, holding generate_image', () => {
    expect(exported).toBe(imageTools);
    expect(imageTools).toMatchObject({ kind: 'set', name: 'imageTools', needs: 'image' });
    expect(imageTools.tools.map((tool) => tool.name)).toEqual(['generate_image']);
    expect(imageTools.tools[0]!.input).toEqual({
      type: 'object',
      properties: {
        prompt: { type: 'string' },
        images: { type: 'array', items: { type: 'string' } },
        size: {
          anyOf: [
            { type: 'string' },
            {
              type: 'object',
              properties: { width: { type: 'integer' }, height: { type: 'integer' } },
              required: ['width', 'height'],
            },
          ],
        },
      },
      required: ['prompt'],
    });
  });

  it('createAgent with imageTools and no image provider throws, naming one', () => {
    expect(() =>
      createAgent({ harnesses: { claude: { auth: 'subscription' } }, tools: [imageTools] }),
    ).toThrow('imageTools need a harness on a provider that serves image, such as pi on fal');
  });

  it('createAgent with imageTools and Pi on fal is accepted', () => {
    expect(() =>
      createAgent({
        harnesses: {
          claude: { auth: 'subscription' },
          pi: { auth: { provider: 'fal', apiKey: 'a-key' } },
        },
        tools: [imageTools],
      }),
    ).not.toThrow();
  });
});

describe('generate_image', () => {
  it('submits one job, blocks until it finishes and answers with the files’ paths', async () => {
    const double = falDouble();
    const reference = join(scratch(), 'reference.png');
    writeFileSync(reference, PIXEL);
    const { run, fake, logged, tmpRoot } = setup(double, {
      prompt: 'Redraw it.',
      images: [reference],
      size: 'square',
    });
    const started = run();
    const events = await collect(started);
    expect(final(events)).toMatchObject({ type: 'done', text: 'drawn' });
    const calling = ofType(logged, 'tool.calling')[0]!;
    const submitted = ofType(logged, 'job.submitted');
    const finished = ofType(logged, 'job.finished');
    expect(calling.tool).toBe('generate_image');
    expect(submitted).toMatchObject([{ ...JOB, sessionId: calling.sessionId }]);
    expect(finished).toMatchObject([{ jobId: JOB.jobId, outcome: 'done' }]);
    expect(ofType(logged, 'tool.called')).toMatchObject([{ callId: calling.callId, ok: true }]);
    // The job is over before the tool answers.
    const order = logged.map((event) => event.type);
    expect(order.indexOf('tool.calling')).toBeLessThan(order.indexOf('job.submitted'));
    expect(order.indexOf('job.finished')).toBeLessThan(order.indexOf('tool.called'));
    // No attempt is logged for it: an attempt is a session's.
    expect(ofType(logged, 'model.attempted').map((event) => event.harness)).toEqual(['fake-a']);
    const result = fake.toolResults[0]!.result;
    expect(result.ok).toBe(true);
    expect(parsed(result.text)).toEqual({ files: finished[0]!.files });
    expect(finished[0]!.files).toHaveLength(1);
    expect(finished[0]!.files[0]!.startsWith(`${tmpRoot}/agent/${started.runId}/`)).toBe(true);
    expect(new Uint8Array(readFileSync(finished[0]!.files[0]!))).toEqual(PIXEL);
    // The request: the image-high row's endpoint and effort, the reference read from its path, the agent's key.
    const submit = double.of('submit');
    expect(submit).toHaveLength(1);
    expect(submit[0]!.url).toBe(`https://queue.fal.run/${ENDPOINT}`);
    expect(submit[0]!.headers['authorization']).toBe(`Key ${KEY}`);
    expect(submit[0]!.body).toEqual({
      prompt: 'Redraw it.',
      image_urls: [`data:image/png;base64,${Buffer.from(PIXEL).toString('base64')}`],
      image_size: 'square',
      quality: 'high',
    });
  });

  it('a size given as a width and a height goes as the object', async () => {
    const double = falDouble();
    const reference = join(scratch(), 'reference.png');
    writeFileSync(reference, PIXEL);
    const { run } = setup(double, {
      prompt: 'p',
      images: [reference],
      size: { width: 1086, height: 1448 },
    });
    await collect(run());
    expect(double.of('submit')[0]!.body).toMatchObject({
      image_size: { width: 1086, height: 1448 },
    });
  });

  it.each([
    ['no prompt', { images: [] }, 'prompt'],
    ['images that are no list of paths', { prompt: 'p', images: 'a.png' }, 'images'],
  ])('arguments with %s are refused before anything is sent', async (_, args, field) => {
    const double = falDouble();
    const { run, fake } = setup(double, args);
    await collect(run());
    expect(fake.toolResults[0]!.result.ok).toBe(false);
    expect(fake.toolResults[0]!.result.text).toContain(field);
    expect(double.sent).toEqual([]);
  });

  it('a reference that cannot be read is a tool error naming the path, with no request', async () => {
    const double = falDouble();
    const missing = join(scratch(), 'missing.png');
    const { run, fake, logged } = setup(double, { prompt: 'p', images: [missing] });
    const events = await collect(run());
    expect(final(events)).toMatchObject({ type: 'done' });
    expect(fake.toolResults[0]!.result.ok).toBe(false);
    expect(fake.toolResults[0]!.result.text).toContain(`invalid: ${missing} cannot be read`);
    expect(ofType(logged, 'tool.called')).toMatchObject([{ ok: false }]);
    expect(double.sent).toEqual([]);
  });

  it('an input the endpoint refuses is a tool error, with no request', async () => {
    const double = falDouble();
    const { run, fake } = setup(double, { prompt: 'p' });
    await collect(run());
    expect(fake.toolResults[0]!.result).toEqual({ ok: false, text: `${ENDPOINT} needs images` });
    expect(double.sent).toEqual([]);
  });

  it.each([
    [
      'a submit answered 401',
      { script: { submit: [bare(401)] }, text: 'fal answered 401', jobs: 0 },
    ],
    [
      'a job that fails at its result',
      { script: { result: [probe.failedMissing] }, text: '422 missing', jobs: 1 },
    ],
  ] as [string, { script: Script; text: string; jobs: number }][])(
    '%s is a tool error the session reads, and the run goes on',
    async (_, { script, text, jobs }) => {
      const double = falDouble(script);
      const reference = join(scratch(), 'reference.png');
      writeFileSync(reference, PIXEL);
      const { run, fake, logged } = setup(double, { prompt: 'p', images: [reference] });
      const events = await collect(run());
      expect(final(events)).toMatchObject({ type: 'done', text: 'drawn' });
      expect(fake.toolResults[0]!.result.ok).toBe(false);
      expect(fake.toolResults[0]!.result.text).toContain(text);
      expect(ofType(logged, 'job.submitted')).toHaveLength(jobs);
      expect(ofType(logged, 'job.finished')).toHaveLength(jobs);
      expect(double.of('submit')).toHaveLength(1);
    },
  );

  it('the run’s cost counts the job’s, and is unknown when the job’s is', async () => {
    const reference = join(scratch(), 'reference.png');
    writeFileSync(reference, PIXEL);
    const args = { prompt: 'p', images: [reference] };
    const known = final(await collect(setup(falDouble(), args).run()));
    expect(known).toMatchObject({ type: 'done', cost: { source: 'estimated' } });
    expect((known as { cost: { usd: number } }).cost.usd).toBeCloseTo(0.0153, 9);
    const unpriced = setup(falDouble({ pricing: [bare(503)] }), args);
    const unknown = final(await collect(unpriced.run()));
    expect(unknown).toMatchObject({ type: 'done', cost: { source: 'unknown' } });
    expect(unknown).not.toHaveProperty('cost.usd');
  });

  it.each([
    ['stop', 1],
    ['kill', 0],
  ] as const)(
    'a %s while the job waits ends the run with %i cancel requests and no job.finished',
    async (how, cancels) => {
      const double = falDouble({ status: [probe.statusInProgress] });
      const reference = join(scratch(), 'reference.png');
      writeFileSync(reference, PIXEL);
      const { run, logged } = setup(double, { prompt: 'p', images: [reference] });
      const started = run();
      const { events, done } = reading(started);
      await waitFor(() => double.of('status').length > 0, 'a status read');
      await started[how]();
      await done;
      expect(events.at(-1)).toMatchObject({ type: 'error', kind: 'aborted' });
      expect(double.of('cancel').map((request) => request.url)).toEqual(
        cancels === 1 ? [JOB.cancelUrl] : [],
      );
      expect(ofType(logged, 'job.submitted')).toHaveLength(1);
      expect(ofType(logged, 'job.finished')).toEqual([]);
      expect(logged.at(-1)).toMatchObject({
        type: 'run.stopped',
        outcome: how === 'stop' ? 'stopped' : 'killed',
      });
    },
  );
});
