// imageTools (src/tools/presets.ts): `generate_image`, a tool of ours that submits one image job on the agent's
// image provider, blocks until the job finishes and answers with the files' paths. Its job events carry the calling
// session's id. The provider is fal's on a `fetch` double (tests/fake/fal-queue.ts), under a test provider id. A
// reference is read only from the folder the sessions work in, which each case makes for itself, or the run's folder.
import { execFileSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { AgentInternals } from '../../src/agent.js';
import { unknownOutcome } from '../../src/continue.js';
import type { RoutingTable } from '../../src/contracts.js';
import { defaults } from '../../src/declarations/defaults.js';
import type { LogEvent } from '../../src/events.js';
import { edgeFiles } from '../../src/harnesses/pi/env-edge.js';
import { onEvent } from '../../src/log.js';
import { eventLogDir } from '../../src/log.server.js';
import { createFalMedia } from '../../src/providers/fal/media.js';
import { createAgent, imageTools as exported } from '../../src/server.js';
import { imageTools } from '../../src/tools/presets.js';
import {
  collect,
  fakeSetup,
  final,
  hostInternals,
  parsed,
  reading,
  waitFor,
} from '../fake/agent.js';
import {
  ENDPOINT,
  JOB,
  PIXEL,
  bare,
  falDouble,
  gated,
  probe,
  type FalDouble,
  type Frame,
  type Script,
} from '../fake/fal-queue.js';
import { fakeDeclaration } from '../fake/harness.js';
import { fakeTable } from '../fake/registry.js';
import { usage, type FakeAttempt, type FakeStep } from '../fake/script.js';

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
  // The real path: a reference is compared after its links are resolved.
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'agent-image-tools-')));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  vi.useRealTimers();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** Fake timers and a clock at 0, with `setImmediate` left real for `waitFor`. */
function fakeClock(): void {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  vi.setSystemTime(0);
}

/** Whether a promise has settled after the turns queued so far, with no timer advanced. */
async function settledNow(promise: Promise<unknown>): Promise<boolean> {
  let settled = false;
  void promise.then(() => (settled = true));
  for (let turn = 0; turn < 30; turn++) await new Promise((resolve) => setImmediate(resolve));
  return settled;
}

const ofType = <T extends LogEvent['type']>(logged: readonly LogEvent[], type: T) =>
  logged.filter((event): event is Extract<LogEvent, { type: T }> => event.type === type);

interface SetupExtra {
  readonly after?: FakeStep[];
  /** The `fetch` the provider sends through, when it is not the double's own. */
  readonly fetch?: typeof fetch;
  /** The folder the sessions work in; one made for the case by default. */
  readonly work?: string;
  readonly files?: Partial<AgentInternals['files']>;
  /** The sessions work where the server build's do by default, and not in `work`. */
  readonly hostWork?: true;
  /** The directory the run's log is kept in, for a run that is continued. */
  readonly logDir?: string;
  /** The script of the session a continue resumes. */
  readonly resumed?: FakeAttempt;
  /** The session's steps in place of its `generate_image` call. */
  readonly steps?: FakeStep[];
  /** A sink of the host's own, handed every event. */
  readonly sink?: (event: LogEvent) => void;
}

/**
 * An agent whose `fake-a` session calls `generate_image` with `args`, beside `fake-k` on the image provider. The
 * sessions work in `work`; `args` may be made from it.
 */
function setup(
  double: FalDouble,
  args: object | ((work: string) => unknown),
  extra: SetupExtra = {},
) {
  const tmpRoot = scratch();
  const work = extra.work ?? scratch();
  const after = extra.after ?? [];
  const made = fakeSetup({
    harnesses: [
      {
        declaration: talker,
        attempts: [
          {
            turns: [
              [
                ...(extra.steps ?? [
                  {
                    type: 'toolCall' as const,
                    name: 'generate_image',
                    args:
                      typeof args === 'function'
                        ? () => (args as (w: string) => unknown)(work)
                        : args,
                  },
                ]),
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
          ...(extra.resumed ? [extra.resumed] : []),
        ],
      },
      { declaration: keyed, attempts: [], auth: { provider: 'test-media', apiKey: KEY } },
    ],
    table: TABLE,
    media: { 'test-media': () => createFalMedia({ fetch: extra.fetch ?? double.fetch }) },
    config: {
      tools: [imageTools],
      ...(extra.logDir === undefined ? {} : { eventLog: [eventLogDir(extra.logDir)] }),
      ...(extra.sink === undefined ? {} : { eventLog: [onEvent(extra.sink)] }),
    },
    internals: {
      tmpRoot,
      ...(extra.hostWork ? {} : { workDir: () => work }),
      files: { ...hostInternals.files, ...extra.files },
    },
  });
  const run = (runId?: string): ReturnType<typeof made.agent.run> =>
    made.agent.run({
      input: 'draw',
      model: { harness: 'fake-a', id: 'fake-model' },
      ...(runId === undefined ? {} : { runId }),
    });
  return { ...made, run, tmpRoot, work };
}

/** A reference image in a folder, by its path. */
function referenceIn(dir: string, name = 'reference.png'): string {
  const path = join(dir, name);
  writeFileSync(path, PIXEL);
  return path;
}
/** `generate_image` arguments naming one reference in the folder the sessions work in. */
const withReference = (work: string): unknown => ({ prompt: 'p', images: [referenceIn(work)] });

/** The path of one reference in the folder the sessions work in. */
const withReferencePath = (work: string): string => referenceIn(work);

const UNUSABLE = (path: string): string => `invalid: ${path} cannot be used as a reference`;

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
    const { run, fake, logged, tmpRoot } = setup(double, (work: string) => ({
      prompt: 'Redraw it.',
      images: [referenceIn(work)],
      size: 'square',
    }));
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
    const { run } = setup(double, (work: string) => ({
      prompt: 'p',
      images: [referenceIn(work)],
      size: { width: 1086, height: 1448 },
    }));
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
      const { run, fake, logged } = setup(double, withReference);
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
    const args = withReference;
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
      const { run, fake, logged } = setup(double, withReference);
      const started = run();
      const { events, done } = reading(started);
      await waitFor(() => double.of('status').length > 0, 'a status read');
      await started[how]();
      await done;
      expect(events.at(-1)).toMatchObject({ type: 'error', kind: 'aborted' });
      // The tool's call ends in an error: it never answers with files it does not have.
      await waitFor(() => fake.toolResults.length === 1, 'the tool’s answer');
      expect(fake.toolResults[0]!.result).toEqual({ ok: false, text: 'run is stopping' });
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

  it('a job that finished is not cancelled by a later stop: only the job still waiting is', async () => {
    const OTHER = `https://queue.fal.run/other-1/requests/second-job`;
    const second: Frame = {
      ...probe.submit,
      body: {
        ...(probe.submit.body as object),
        request_id: 'second-job',
        status_url: `${OTHER}/status`,
        response_url: OTHER,
        cancel_url: `${OTHER}/cancel`,
      },
    };
    const double = falDouble({
      submit: [probe.submit, second],
      status: [probe.statusCompleted, probe.statusInProgress],
    });
    let work = '';
    const { run, logged } = setup(
      double,
      (dir: string) => {
        work = dir;
        return { prompt: 'p', images: [referenceIn(dir)] };
      },
      {
        after: [
          {
            type: 'toolCall',
            name: 'generate_image',
            args: () => ({ prompt: 'again', images: [join(work, 'reference.png')] }),
          },
        ],
      },
    );
    const started = run();
    const { done } = reading(started);
    await waitFor(() => double.of('status').length === 2, 'the second job’s status read');
    await started.stop();
    await done;
    expect(ofType(logged, 'job.finished').map((event) => event.jobId)).toEqual([JOB.jobId]);
    expect(double.of('cancel').map((request) => request.url)).toEqual([`${OTHER}/cancel`]);
  });
});

describe('a job a generate_image submit returns is logged before the run ends', () => {
  it.each(['kill', 'stop'] as const)(
    'a %s while the submit is in flight waits for it: the job the provider accepted is logged before run.stopped',
    async (how) => {
      fakeClock();
      const double = falDouble({ status: [probe.statusInProgress] });
      const gate = gated(double.fetch, 'POST');
      const { run, logged } = setup(double, withReference, { fetch: gate.fetch });
      const started = run();
      const { events, done } = reading(started);
      await waitFor(() => gate.held() === 1, 'the submit to be held');
      const ended = how === 'kill' ? started.kill() : started.stop({ timeoutMs: 50 });
      // The stop's timeout passes: the submit is still waited for.
      await vi.advanceTimersByTimeAsync(1000);
      expect(await settledNow(ended)).toBe(false);
      expect(ofType(logged, 'run.stopped')).toEqual([]);
      gate.release();
      await ended;
      await done;
      const order = logged.map((event) => event.type);
      expect(ofType(logged, 'job.submitted')).toMatchObject([JOB]);
      expect(order.indexOf('job.submitted')).toBeLessThan(order.indexOf('run.stopped'));
      expect(logged.at(-1)).toMatchObject({
        type: 'run.stopped',
        outcome: how === 'stop' ? 'stopped' : 'killed',
      });
      expect(ofType(logged, 'job.finished')).toEqual([]);
      // A stop then sends its one cancel; a kill sends nothing, and neither reads the job's status.
      expect(double.sent.map((request) => request.kind)).toEqual(
        how === 'stop' ? ['submit', 'cancel'] : ['submit'],
      );
      expect(events.at(-1)).toMatchObject({ type: 'error', kind: 'aborted' });
    },
  );

  it.each([50, 5000])(
    'stop({ timeoutMs: %i }) then a kill while the submit is in flight: the job the provider accepted is sent its one cancel, whose reply is not waited for',
    async (timeoutMs) => {
      fakeClock();
      const double = falDouble({ status: [probe.statusInProgress], cancel: ['never'] });
      const gate = gated(double.fetch, 'POST');
      const { run, logged } = setup(double, withReference, { fetch: gate.fetch });
      const started = run();
      const { done } = reading(started);
      await waitFor(() => gate.held() === 1, 'the submit to be held');
      const stopped = started.stop({ timeoutMs });
      const killed = started.kill();
      expect(await settledNow(stopped)).toBe(false);
      gate.release();
      // No timer is advanced: the cancel never answers, and nothing waits for it.
      await stopped;
      await killed;
      await done;
      expect(double.sent.map((request) => request.kind)).toEqual(['submit', 'cancel']);
      expect(double.of('cancel')[0]!.url).toBe(JOB.cancelUrl);
      const order = logged.map((event) => event.type);
      expect(order.indexOf('job.submitted')).toBeLessThan(order.indexOf('run.stopped'));
      expect(logged.at(-1)).toMatchObject({ type: 'run.stopped', outcome: 'stopped' });
      // The cancel is given up with every other request, 60 s after it was sent.
      expect(vi.getTimerCount()).toBe(1);
      await vi.advanceTimersByTimeAsync(defaults.mediaFailMs);
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it('a stop that waited 4 s of its 5 s for the submit waits 1 s more for the cancel’s reply, not 5', async () => {
    fakeClock();
    const double = falDouble({ status: [probe.statusInProgress], cancel: ['never'] });
    const gate = gated(double.fetch, 'POST');
    const { run, logged } = setup(double, withReference, { fetch: gate.fetch });
    const started = run();
    const { done } = reading(started);
    await waitFor(() => gate.held() === 1, 'the submit to be held');
    const stopped = started.stop({ timeoutMs: 5000 });
    await vi.advanceTimersByTimeAsync(4000);
    gate.release();
    await waitFor(() => double.of('cancel').length === 1, 'the cancel');
    await vi.advanceTimersByTimeAsync(999);
    expect(await settledNow(stopped)).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await stopped;
    await done;
    expect(logged.at(-1)).toMatchObject({ type: 'run.stopped', outcome: 'stopped' });
  });

  it.each(['kill', 'stop'] as const)(
    'a %s while the submit never answers ends when the submit is given up, at 60 s, with no job',
    async (how) => {
      fakeClock();
      const double = falDouble({ submit: ['never'] });
      const { run, logged } = setup(double, withReference);
      const started = run();
      const { done } = reading(started);
      await waitFor(() => double.of('submit').length === 1, 'the submit');
      const ended = how === 'kill' ? started.kill() : started.stop({ timeoutMs: 50 });
      await vi.advanceTimersByTimeAsync(defaults.mediaFailMs - 1);
      expect(await settledNow(ended)).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      await ended;
      await done;
      expect(ofType(logged, 'job.submitted')).toEqual([]);
      expect(logged.at(-1)).toMatchObject({ type: 'run.stopped' });
      expect(double.sent.map((request) => request.kind)).toEqual(['submit']);
      expect(vi.getTimerCount()).toBe(0);
    },
  );
});

describe('a stop or a kill of an agent run waits on no request without an end', () => {
  it('stop({ timeoutMs: 50 }) with a cancel that never answers ends at its timeout, stopped', async () => {
    const double = falDouble({ status: [probe.statusInProgress], cancel: ['never'] });
    const { run, logged } = setup(double, withReference);
    const started = run();
    const { events, done } = reading(started);
    await waitFor(() => double.of('status').length > 0, 'a status read');
    fakeClock();
    const stopped = started.stop({ timeoutMs: 50 });
    await waitFor(() => double.of('cancel').length === 1, 'the cancel');
    await vi.advanceTimersByTimeAsync(49);
    expect(await settledNow(stopped)).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await stopped;
    await done;
    expect(logged.at(-1)).toMatchObject({ type: 'run.stopped', outcome: 'stopped' });
    expect(events.at(-1)).toMatchObject({ type: 'error', kind: 'aborted' });
    expect(double.of('cancel')).toHaveLength(1);
    // The cancel left unanswered is given up with every other request, 60 s after it was sent.
    await vi.advanceTimersByTimeAsync(defaults.mediaFailMs);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('a kill during a stop whose cancel never answers ends the run at once, and the cancel sent is left to its own end', async () => {
    const double = falDouble({ status: [probe.statusInProgress], cancel: ['never'] });
    const { run, logged } = setup(double, withReference);
    const started = run();
    const { done } = reading(started);
    await waitFor(() => double.of('status').length > 0, 'a status read');
    fakeClock();
    const stopped = started.stop();
    await waitFor(() => double.of('cancel').length === 1, 'the cancel');
    expect(await settledNow(stopped)).toBe(false);
    await started.kill();
    await stopped;
    await done;
    expect(logged.at(-1)).toMatchObject({ type: 'run.stopped', outcome: 'stopped' });
    expect(double.of('cancel')).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(defaults.mediaFailMs);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(['kill', 'stop'] as const)(
    'a %s while a job’s pricing read never answers ends at once',
    async (how) => {
      const double = falDouble({ pricing: ['never'] });
      const { run, logged } = setup(double, withReference);
      const started = run();
      const { done } = reading(started);
      await waitFor(() => double.of('pricing').length === 1, 'the pricing read');
      fakeClock();
      // No timer is advanced.
      await (how === 'kill' ? started.kill() : started.stop({ timeoutMs: 50 }));
      await done;
      expect(logged.at(-1)).toMatchObject({
        type: 'run.stopped',
        outcome: how === 'stop' ? 'stopped' : 'killed',
      });
      expect(ofType(logged, 'job.finished')).toEqual([]);
      expect(vi.getTimerCount()).toBe(0);
    },
  );
});

describe('the cost of a tool’s job that ended in error', () => {
  it('a 422 billing 0 units costs 0 USD, and the run’s cost stays known', async () => {
    const double = falDouble({ result: [probe.failedMissing] });
    const { run, logged } = setup(double, withReference);
    const end = final(await collect(run()));
    expect(end).toMatchObject({ type: 'done', cost: { usd: 0.01, source: 'estimated' } });
    expect(ofType(logged, 'job.finished')).toMatchObject([
      { outcome: 'error', cost: { usd: 0, source: 'estimated' } },
    ]);
  });

  it('an error reply with no billable-units header makes the run’s cost unknown', async () => {
    const double = falDouble({ result: [{ ...probe.failedMissing, headers: {} }] });
    const { run, logged } = setup(double, withReference);
    const end = final(await collect(run()));
    expect(end).toMatchObject({ type: 'done', cost: { source: 'unknown' } });
    expect(ofType(logged, 'job.finished')[0]!.cost).toEqual({ source: 'unknown' });
  });
});

describe('continuing an agent run whose tool left a job unfinished', () => {
  it('sends the provider no request for that job, and tells the session its call’s outcome is unknown', async () => {
    const double = falDouble({ status: [probe.statusInProgress] });
    const { run, fake, logged } = setup(double, withReference, {
      logDir: scratch(),
      resumed: {
        turns: [
          [{ type: 'turnEnd', text: 'resumed', usage: usage(1, 1), cost: { source: 'unknown' } }],
        ],
      },
    });
    const first = run();
    const { done } = reading(first);
    await waitFor(() => double.of('status').length > 0, 'a status read');
    await first.kill();
    await done;
    const sent = double.sent.length;
    expect(final(await collect(run(first.runId)))).toMatchObject({ type: 'done', text: 'resumed' });
    expect(double.sent).toHaveLength(sent);
    expect(ofType(logged, 'job.submitted')).toHaveLength(1);
    expect(ofType(logged, 'job.finished')).toEqual([]);
    const { callId } = ofType(logged, 'tool.calling')[0]!;
    const starts = fake.calls.filter((call) => call.type === 'start');
    expect(starts.at(-1)!.input).toContainEqual({
      type: 'text',
      text: unknownOutcome('generate_image', callId),
    });
  });
});

describe('a reference generate_image is given', () => {
  /** Runs one call naming `path`, and answers the tool's result with the requests sent. */
  async function called(
    path: string | ((work: string, tmpRoot: string) => string),
    extra: SetupExtra & { runId?: string } = {},
  ): Promise<{ result: { ok: boolean; text: string }; double: FalDouble; given: string }> {
    const double = falDouble();
    let given = '';
    const made = setup(
      double,
      (work: string) => {
        given = typeof path === 'string' ? path : path(work, made.tmpRoot);
        return { prompt: 'p', images: [given] };
      },
      extra,
    );
    await collect(made.run(extra.runId));
    return { result: made.fake.toolResults[0]!.result, double, given };
  }

  it('a relative path names a file in the folder the sessions work in, not the process’s', async () => {
    const { result, double } = await called((work) => {
      mkdirSync(join(work, 'art'));
      referenceIn(join(work, 'art'), 'plate.png');
      return 'art/plate.png';
    });
    expect(result.ok).toBe(true);
    expect((double.of('submit')[0]!.body as { image_urls: string[] }).image_urls).toEqual([
      `data:image/png;base64,${Buffer.from(PIXEL).toString('base64')}`,
    ]);
  });

  it('a file in the run’s own folder is read, by its absolute path', async () => {
    const { result, double } = await called(
      (_, tmpRoot) => {
        mkdirSync(join(tmpRoot, 'agent', 'run-with-a-file'), { recursive: true });
        return referenceIn(join(tmpRoot, 'agent', 'run-with-a-file'), '1-attached.png');
      },
      { runId: 'run-with-a-file' },
    );
    expect(result.ok).toBe(true);
    expect(double.of('submit')).toHaveLength(1);
  });

  it('a link in the folder to a file in the folder is read', async () => {
    const { result } = await called((work) => {
      symlinkSync(referenceIn(work, 'real.png'), join(work, 'link.png'));
      return join(work, 'link.png');
    });
    expect(result.ok).toBe(true);
  });

  it('a working folder that is itself a link is resolved before the comparison: a file in it is read', async () => {
    const real = scratch();
    const link = join(scratch(), 'work');
    symlinkSync(real, link);
    referenceIn(real, 'plate.png');
    const { result, double } = await called('plate.png', { work: link });
    expect(result.ok).toBe(true);
    expect(double.of('submit')).toHaveLength(1);
  });

  it.each([
    ['a path that names nothing', (work: string) => join(work, 'missing.png')],
    ['a directory', (work: string) => (mkdirSync(join(work, 'dir.png')), join(work, 'dir.png'))],
    [
      'a FIFO, which a read would wait on',
      (work: string) => (execFileSync('mkfifo', [join(work, 'fifo.png')]), join(work, 'fifo.png')),
    ],
    ['an image outside the folder', () => referenceIn(scratch())],
    [
      'an image in a sibling folder whose name begins with the folder’s name',
      (work: string) => {
        mkdirSync(`${work}-twin`);
        dirs.push(`${work}-twin`);
        return referenceIn(`${work}-twin`);
      },
    ],
    [
      'an image in another run’s folder',
      (_: string, tmpRoot: string) => {
        mkdirSync(join(tmpRoot, 'agent', 'another-run'), { recursive: true });
        return referenceIn(join(tmpRoot, 'agent', 'another-run'));
      },
    ],
    [
      'a link in the folder to an image outside it',
      (work: string) => (
        symlinkSync(referenceIn(scratch()), join(work, 'out.png')),
        join(work, 'out.png')
      ),
    ],
    [
      'a relative path that leaves the folder',
      (work: string) => {
        const outside = scratch();
        referenceIn(outside);
        mkdirSync(join(work, 'sub'));
        // From the folder, up to the scratch root and down into the other one.
        return `sub/../../${outside.split('/').pop()!}/reference.png`;
      },
    ],
    ['a relative path to a file the process’s folder holds', () => 'package.json'],
    [
      'a file one byte over the bound',
      (work: string) => {
        const path = referenceIn(work, 'large.png');
        truncateSync(path, defaults.mediaReferenceBytes + 1);
        return path;
      },
    ],
    ['a path with a NUL in it', (work: string) => join(work, 'a\0b.png')],
  ] as [string, (work: string, tmpRoot: string) => string][])(
    '%s is refused before any request, in the one sentence that names the path as given',
    async (_, path) => {
      const { result, double, given } = await called(path);
      expect(result).toEqual({ ok: false, text: UNUSABLE(given) });
      expect(double.sent).toEqual([]);
    },
  );

  it('the bound is 16 MiB, and a file of exactly that size is read', async () => {
    expect(defaults.mediaReferenceBytes).toBe(16 * 1024 * 1024);
    const { result, double } = await called((work) => {
      const path = referenceIn(work, 'largest.png');
      truncateSync(path, defaults.mediaReferenceBytes);
      return path;
    });
    expect(result.ok).toBe(true);
    expect(double.of('submit')).toHaveLength(1);
  });

  it('a file over the bound is refused by its size, before it is read', async () => {
    let reads = 0;
    const { result, double, given } = await called(
      (work) => {
        const path = referenceIn(work, 'large.png');
        truncateSync(path, defaults.mediaReferenceBytes + 1);
        return path;
      },
      { files: { readFile: () => Promise.reject(new Error(`read ${String((reads += 1))}`)) } },
    );
    expect(result).toEqual({ ok: false, text: UNUSABLE(given) });
    expect(reads).toBe(0);
    expect(double.sent).toEqual([]);
  });

  it('a file that grew past the bound while it was read is refused', async () => {
    const { result, double, given } = await called(withReferencePath, {
      files: { readFile: () => Promise.resolve(new Uint8Array(defaults.mediaReferenceBytes + 1)) },
    });
    expect(result).toEqual({ ok: false, text: UNUSABLE(given) });
    expect(double.sent).toEqual([]);
  });

  it('a read that fails is refused in the same sentence, with nothing of the failure', async () => {
    const { result, given } = await called(withReferencePath, {
      files: { readFile: () => Promise.reject(new Error('EIO: i/o error, read')) },
    });
    expect(result).toEqual({ ok: false, text: UNUSABLE(given) });
  });

  it('with no folder of the host’s choosing, the server build’s sessions work in the process’s folder', async () => {
    const double = falDouble();
    // The tests run in the package's folder.
    const args = { prompt: 'p', images: ['tests/fixtures/pixel.png'] };
    const { run, fake } = setup(double, args, { hostWork: true });
    await collect(run());
    expect(fake.toolResults[0]!.result.ok).toBe(true);
    expect(double.of('submit')).toHaveLength(1);
  });

  it('a read that ends after the run began to end starts no submit', async () => {
    const double = falDouble();
    let release: (data: Uint8Array) => void = () => undefined;
    let reads = 0;
    const { run, logged } = setup(double, withReference, {
      files: {
        // A read that heeds no signal.
        readFile: () =>
          new Promise<Uint8Array>((resolve) => {
            reads += 1;
            release = resolve;
          }),
      },
    });
    const started = run();
    const { done } = reading(started);
    await waitFor(() => reads === 1, 'the read to begin');
    await started.kill();
    await done;
    release(PIXEL);
    await new Promise((resolve) => setImmediate(resolve));
    expect(logged.at(-1)).toMatchObject({ type: 'run.stopped', outcome: 'killed' });
    expect(double.sent).toEqual([]);
  });

  it('the read is asynchronous and ends with the run: a kill during it sends nothing', async () => {
    const double = falDouble();
    let reads = 0;
    const { run, fake, logged } = setup(double, withReference, {
      files: {
        // A read that ends only with its signal's abort.
        readFile: (_path, signal) =>
          new Promise<Uint8Array>((_resolve, reject) => {
            reads += 1;
            signal.addEventListener('abort', () => reject(signal.reason as Error));
          }),
      },
    });
    const started = run();
    const { done } = reading(started);
    await waitFor(() => reads === 1, 'the read to begin');
    await started.kill();
    await done;
    expect(logged.at(-1)).toMatchObject({ type: 'run.stopped', outcome: 'killed' });
    expect(double.sent).toEqual([]);
    // The tool's answer is the stop's, not a refusal of the path: the file was never judged.
    await waitFor(() => fake.toolResults.length === 1, 'the tool’s answer');
    expect(fake.toolResults[0]!.result).toEqual({ ok: false, text: 'run is stopping' });
  });
});

describe('a run that began to end between a reference’s read and the submit', () => {
  // The edge build's read settles by microtask, so a stop or a kill can land in the same drain as the tool call.
  const files: Partial<AgentInternals['files']> = {
    readFile: (path, signal) => edgeFiles.readFile(path, signal),
  };
  const order = (logged: readonly LogEvent[]): string[] => logged.map((event) => event.type);
  /** The double's `fetch`, with its submits counted at the call: the double lists a request once its body is read. */
  function counted(double: FalDouble): { fetch: typeof fetch; submits: () => number } {
    let submits = 0;
    return {
      fetch: (input, init) => {
        if (init?.method === 'POST') submits += 1;
        return double.fetch(input, init);
      },
      submits: () => submits,
    };
  }
  /** The macrotasks in which anything the run left would be sent. */
  const later = async (): Promise<void> => {
    for (let turn = 0; turn < 30; turn++) await new Promise((resolve) => setImmediate(resolve));
  };
  /** Whether each row had sent its submit when the run was ended, by the microtasks before that. */
  const rows = new Map<string, boolean[]>();

  for (const how of ['kill', 'stop'] as const)
    it.each([0, 1, 2, 3, 4, 5, 6])(
      `a ${how} %i microtasks after the tool call: no submit is sent once the run began to end, and one sent before is logged before run.stopped`,
      async (microtasks) => {
        const double = falDouble({ status: [probe.statusInProgress] });
        const sends = counted(double);
        const { run, fake, logged, work } = setup(
          double,
          {},
          { files, fetch: sends.fetch, steps: [{ type: 'acknowledged' }, { type: 'hold' }] },
        );
        const started = run();
        const { done } = reading(started);
        await waitFor(() => fake.callsOf('start').length === 1, 'the session');
        const { tools } = fake.callsOf('start')[0]!.spec;
        const args = { prompt: 'p', images: [referenceIn(work)] };
        const answer = tools.call({ callId: 'c0', name: 'generate_image', args });
        for (let turn = 0; turn < microtasks; turn++) await Promise.resolve();
        const before = sends.submits();
        await (how === 'kill' ? started.kill() : started.stop({ timeoutMs: 50 }));
        await done;
        await later();
        expect(sends.submits()).toBe(before);
        if (before === 0) {
          expect(double.sent).toEqual([]);
          expect(ofType(logged, 'job.submitted')).toEqual([]);
          // The entry check's answer, or the core's for a call the session's end came before.
          expect(['run is stopping', 'the turn has ended']).toContain((await answer).text);
        } else {
          expect(ofType(logged, 'job.submitted')).toMatchObject([JOB]);
          expect(order(logged).indexOf('job.submitted')).toBeLessThan(
            order(logged).indexOf('run.stopped'),
          );
        }
        expect(logged.at(-1)).toMatchObject({ type: 'run.stopped' });
        rows.set(how, [...(rows.get(how) ?? []), before === 1]);
      },
    );

  it.each(['kill', 'stop'] as const)(
    'the rows of a %s hold both sides: the first find no submit sent, the last find it in flight',
    (how) => {
      const row = rows.get(how)!;
      expect(row).toHaveLength(7);
      expect(row[0]).toBe(false);
      expect(row[6]).toBe(true);
    },
  );

  it.each([0, 1, 2, 3, 4, 5, 6])(
    'an onEvent sink that calls run.kill() %i awaits after tool.calling: no submit is sent once it has',
    async (awaits) => {
      const double = falDouble({ status: [probe.statusInProgress] });
      const sends = counted(double);
      let before = -1;
      const handle: { run?: ReturnType<ReturnType<typeof setup>['run']> } = {};
      const guard = async (event: LogEvent): Promise<void> => {
        if (event.type !== 'tool.calling') return;
        for (let turn = 0; turn < awaits; turn++) await Promise.resolve();
        before = sends.submits();
        void handle.run!.kill();
      };
      const { run, logged } = setup(double, withReference, {
        files,
        fetch: sends.fetch,
        sink: (event) => void guard(event),
      });
      handle.run = run();
      await collect(handle.run);
      await later();
      expect(before).toBeGreaterThanOrEqual(0);
      expect(sends.submits()).toBe(before);
      if (before === 1)
        expect(order(logged).indexOf('job.submitted')).toBeLessThan(
          order(logged).indexOf('run.stopped'),
        );
      else expect(double.sent).toEqual([]);
      expect(logged.at(-1)).toMatchObject({ type: 'run.stopped', outcome: 'killed' });
    },
  );
});
