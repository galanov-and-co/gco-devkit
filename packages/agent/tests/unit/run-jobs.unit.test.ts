// A run's jobs (P1, decisions 14 and 15): `imageTools` (`image_create` and the shared `job_*` tools), the run's job
// table polled in the background, `job.submitted` and `job.finished`, the files kept in the run folder, the done
// run's wait, `stop()` and `kill()` leaving jobs open, and a continue that collects them and never submits. The
// provider is the test-only fake media provider (src/testing/media.ts); video runs through a log whose job ids name
// video, since no tool creates one.
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { AgentInternals } from '../../src/agent.js';
import { createAgentFrom } from '../../src/agent.js';
import type { RoutingTable } from '../../src/contracts.js';
import { defaults } from '../../src/declarations/defaults.js';
import { AgentError, PollFailure } from '../../src/errors.js';
import type { LogEvent, RunStreamEvent } from '../../src/events.js';
import { onEvent } from '../../src/log.js';
import { eventLogDir } from '../../src/log.server.js';
import * as server from '../../src/server.js';
import { fakeDeclaration } from '../../src/testing/harness.js';
import {
  FAKE_BYTES,
  createFakeMedia,
  fakeMediaProvider,
  finished,
  inProgress,
  type FakeMediaScript,
} from '../../src/testing/media.js';
import { usage, type FakeAttempt, type FakeStep } from '../../src/testing/script.js';
import { defineTool, imageTools, type ToolSet } from '../../src/tools/presets.js';
import { fakeSetup, final, hostInternals, parsed, reading, waitFor } from '../fake/agent.js';
import { testProvider } from '../fake/provider.js';
import { fakeRegistry, fakeTable } from '../fake/registry.js';

const KEY = 'key-of-the-agent';
const talker = fakeDeclaration({ id: 'fake-a' });
const keyed = fakeDeclaration({ id: 'fake-k', auth: ['apiKey'], textProtocols: ['openai-chat'] });
const TABLE: RoutingTable = {
  review: fakeTable['review']!,
  'image-high': {
    kind: 'media',
    cells: [{ harness: 'fake-k', model: 'fake-image', effort: 'high', priority: 0 }],
  },
};
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);

const dirs: string[] = [];
function scratch(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'agent-run-jobs-')));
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

interface Extra {
  /** The talker's steps, in place of one `image_create`. */
  readonly steps?: FakeStep[];
  /** Attempts after the first: what a continue resumes. */
  readonly resumed?: FakeAttempt[];
  readonly logDir?: string;
  readonly files?: Partial<AgentInternals['files']>;
  /** The registry carries no media adapter. */
  readonly noAdapter?: true;
  readonly tools?: readonly (ToolSet | ReturnType<typeof defineTool>)[];
}

const turnEnd: FakeStep = {
  type: 'turnEnd',
  text: 'drawn',
  usage: usage(10, 5),
  cost: { usd: 0.01, source: 'estimated' },
};

function setup(script: FakeMediaScript = {}, extra: Extra = {}) {
  const media = createFakeMedia(script);
  const tmpRoot = scratch();
  const work = scratch();
  writeFileSync(join(work, 'reference.png'), PNG);
  const logged: LogEvent[] = [];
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
                    name: 'image_create',
                    args: { prompt: 'Redraw it.', images: ['reference.png'], size: 'square' },
                  },
                ]),
                turnEnd,
              ],
            ],
          },
          ...(extra.resumed ?? []),
        ],
      },
      { declaration: keyed, attempts: [], auth: { provider: 'fake-media', apiKey: KEY } },
    ],
    table: TABLE,
    providers: [testProvider, fakeMediaProvider],
    ...(extra.noAdapter ? {} : { media: { 'fake-media': () => media.adapter } }),
    config: {
      tools: extra.tools ?? [imageTools],
      eventLog: [
        onEvent((event) => logged.push(event)),
        ...(extra.logDir === undefined ? [] : [eventLogDir(extra.logDir)]),
      ],
    },
    internals: {
      tmpRoot,
      workDir: () => work,
      // A read that settles on the microtask queue: the host's settles on the I/O pool, off the fake clock, so a
      // fake clock would move on while it reads and every time after it would shift.
      files: {
        ...hostInternals.files,
        readFile: (path: string) => Promise.resolve(new Uint8Array(readFileSync(path))),
        ...extra.files,
      },
    },
  });
  const run = (runId?: string) =>
    made.agent.run({
      input: 'draw',
      model: { harness: 'fake-a', id: 'fake-model' },
      ...(runId === undefined ? {} : { runId }),
    });
  /** The tool results so far, parsed. */
  const answers = (): unknown[] =>
    made.fake.toolResults.map((entry) =>
      entry.result.ok ? parsed(entry.result.text) : { refused: entry.result.text },
    );
  /** The job id the first `image_create` answered. */
  const jobId = (): string => (answers()[0] as { job_id: string }).job_id;
  return { ...made, media, run, tmpRoot, work, logged, answers, jobId };
}

/** Plays a run to its end on the fake clock, advancing it until the stream ends. */
async function played(run: AsyncIterable<RunStreamEvent>, stepMs = 1000, limitMs = 3_600_000) {
  const { events, done } = reading(run as never);
  let ended = false;
  void done.then(() => (ended = true));
  for (let at = 0; at < limitMs && !ended; at += stepMs) {
    await vi.advanceTimersByTimeAsync(stepMs);
  }
  await done;
  return events;
}

const callAfter = (name: string, args: () => unknown): FakeStep => ({
  type: 'toolCall',
  name,
  args,
});

describe('imageTools', () => {
  it('holds image_create and the four job_* tools; generate_image and videoTools are gone', () => {
    expect(server.imageTools).toBe(imageTools);
    expect(imageTools).toMatchObject({ kind: 'set', name: 'imageTools', needs: 'image' });
    expect(imageTools.tools.map((tool) => tool.name)).toEqual([
      'image_create',
      'job_list',
      'job_read',
      'job_wait',
      'job_cancel',
    ]);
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
    expect(Object.keys(server)).not.toContain('videoTools');
    expect(JSON.stringify(imageTools)).not.toContain('generate_image');
  });

  it('one definition listed by two sets is accepted; two definitions under one name are refused', () => {
    const jobsOnly: ToolSet = {
      kind: 'set',
      name: 'jobTools',
      tools: imageTools.tools.slice(1),
    };
    const registry = fakeRegistry({
      harnesses: [talker, keyed],
      providers: [testProvider, fakeMediaProvider],
      media: { 'fake-media': () => createFakeMedia().adapter },
      table: TABLE,
    });
    const config = (tools: unknown[]) =>
      ({
        harnesses: { 'fake-k': { auth: { provider: 'fake-media', apiKey: KEY } } },
        tools,
      }) as never;
    expect(() =>
      createAgentFrom(registry, config([imageTools, jobsOnly]), hostInternals),
    ).not.toThrow();
    const impostor = defineTool({
      name: 'job_list',
      description: 'another',
      input: { type: 'object' },
      handler: () => 'x',
    });
    expect(() => createAgentFrom(registry, config([imageTools, impostor]), hostInternals)).toThrow(
      "tool 'job_list' is listed twice",
    );
  });
});

describe('image_create', () => {
  it('answers the job id and its kind at once, logging job.submitted with meta and the calling session', async () => {
    fakeClock();
    const { run, media, logged, answers, jobId } = setup({ poll: ['never'] });
    const started = run();
    const { done } = reading(started);
    await waitFor(() => answers().length === 1, 'the tool’s answer');
    expect(answers()[0]).toEqual({ job_id: jobId(), kind: 'image' });
    expect(jobId()).toMatch(/^image\.fake-media\.0\.1\./);
    const calling = ofType(logged, 'tool.calling')[0]!;
    expect(ofType(logged, 'job.submitted')).toMatchObject([
      {
        jobId: jobId(),
        meta: {
          provider: 'fake-media',
          endpoint: 'fake-image',
          providerJobId: 'job-1',
          category: 'image-high',
          submittedAt: new Date(0).toISOString(),
        },
        sessionId: calling.sessionId,
      },
    ]);
    expect(ofType(logged, 'job.finished')).toEqual([]);
    // One attempt per cell, against the tool's call: the cell's harness, model and effort.
    expect(ofType(logged, 'model.attempted').filter((e) => e.harness === 'fake-k')).toMatchObject([
      {
        callId: calling.callId,
        harness: 'fake-k',
        model: 'fake-image',
        effort: 'high',
        outcome: 'ok',
      },
    ]);
    // The request: the reference read from the working folder, as bytes, and the key.
    expect(media.of('submit')[0]).toMatchObject({
      key: KEY,
      request: {
        kind: 'image',
        endpoint: 'fake-image',
        effort: 'high',
        input: { prompt: 'Redraw it.', images: [PNG], size: 'square' },
      },
    });
    await started.kill();
    await done;
  });

  it('an https link passes through as a link; any other scheme is refused before anything is sent', async () => {
    fakeClock();
    const { run, media, answers } = setup(
      { poll: ['never'] },
      {
        steps: [
          {
            type: 'toolCall',
            name: 'image_create',
            args: { prompt: 'p', images: ['https://files.example/ref.png'] },
          },
          {
            type: 'toolCall',
            name: 'image_create',
            args: { prompt: 'p', images: ['http://files.example/ref.png'] },
          },
          {
            type: 'toolCall',
            name: 'image_create',
            args: { prompt: 'p', images: ['data:image/png;base64,AAAA'] },
          },
        ],
      },
    );
    const started = run();
    const { done } = reading(started);
    await waitFor(() => answers().length === 3, 'the tool’s answers');
    expect(media.of('submit')).toHaveLength(1);
    const images = media.of('submit')[0]!.request!.input.images!;
    expect(images).toHaveLength(1);
    expect(images[0]).toBeInstanceOf(URL);
    expect(String(images[0])).toBe('https://files.example/ref.png');
    for (const answer of answers().slice(1))
      expect((answer as { refused: string }).refused).toMatch(/^invalid: /);
    await started.kill();
    await done;
  });

  it('a path outside the folders is refused in one sentence, with no request', async () => {
    fakeClock();
    const outside = join(scratch(), 'x.png');
    writeFileSync(outside, PNG);
    const { run, media, answers } = setup(
      {},
      {
        steps: [
          { type: 'toolCall', name: 'image_create', args: { prompt: 'p', images: [outside] } },
        ],
      },
    );
    await played(run());
    expect(answers()).toEqual([{ refused: `invalid: ${outside} cannot be used as a reference` }]);
    expect(media.calls).toEqual([]);
  });

  it('a submit that fails is a tool error carrying sent: false, and so is its model.attempted', async () => {
    fakeClock();
    const { run, answers, logged } = setup({
      submit: [new AgentError('auth', 'no key', { sent: false })],
    });
    await played(run());
    expect(answers()).toEqual([
      { refused: JSON.stringify({ error: { kind: 'auth', message: 'no key', sent: false } }) },
    ]);
    expect(ofType(logged, 'model.attempted').filter((e) => e.harness === 'fake-k')).toMatchObject([
      { outcome: 'error', error: { kind: 'auth', sent: false } },
    ]);
    expect(ofType(logged, 'job.submitted')).toEqual([]);
  });
});

describe('the job table', () => {
  it('polls in the background, keeps the files in the run folder and logs job.finished; the run’s cost counts the job’s', async () => {
    fakeClock();
    const { run, logged, media, jobId } = setup({ poll: [inProgress(), finished()] });
    const started = run();
    const events = await played(started);
    const ended = ofType(logged, 'job.finished');
    expect(ended).toMatchObject([
      { jobId: jobId(), status: 'finished', cost: { usd: 0.04, source: 'estimated' } },
    ]);
    const files = ended[0]!.files!;
    expect(files).toHaveLength(1);
    expect(files[0]!.startsWith(join(scratchRootOf(files[0]!), 'agent', started.runId))).toBe(true);
    expect(new Uint8Array(readFileSync(files[0]!))).toEqual(FAKE_BYTES);
    expect(media.of('fetchFile')[0]).toMatchObject({
      key: KEY,
      file: { url: 'https://files.example/out-1.png' },
    });
    const done = final(events) as { type: string; cost: { usd: number } };
    expect(done).toMatchObject({ type: 'done', text: 'drawn', cost: { source: 'estimated' } });
    expect(done.cost.usd).toBeCloseTo(0.05, 9);
    expect(done).not.toHaveProperty('openJobs');
    expect(done).not.toHaveProperty('pendingFiles');
    expect(done).not.toHaveProperty('files');
  });

  it('a failed job logs job.finished failed with its error and cost', async () => {
    fakeClock();
    const { run, logged } = setup({
      poll: [
        {
          status: 'failed',
          error: new AgentError('refusal', 'refused'),
          cost: { usd: 0, source: 'estimated' },
        },
      ],
    });
    await played(run());
    expect(ofType(logged, 'job.finished')).toMatchObject([
      {
        status: 'failed',
        error: { kind: 'refusal', message: 'refused' },
        cost: { usd: 0, source: 'estimated' },
      },
    ]);
  });

  it('polls on the schedule: at once, then 1, 2, 4 and 8 s, then every 10 s', async () => {
    fakeClock();
    const { run, media } = setup({
      poll: [...Array.from({ length: 7 }, () => inProgress()), finished()],
    });
    await played(run());
    expect(media.of('poll').map((call) => call.at)).toEqual([
      0, 1000, 3000, 7000, 15_000, 25_000, 35_000, 45_000,
    ]);
  });

  it('a download that fails is tried again at the next cycle; job.finished is logged once the files are kept', async () => {
    fakeClock();
    const { run, logged, media } = setup({
      poll: [finished()],
      fetchFile: [new AgentError('transient', 'stalled'), FAKE_BYTES],
    });
    await played(run());
    expect(media.of('fetchFile')).toHaveLength(2);
    expect(media.of('fetchFile')[1]!.at - media.of('fetchFile')[0]!.at).toBe(defaults.mediaPollMs);
    expect(ofType(logged, 'job.finished')).toHaveLength(1);
    expect(ofType(logged, 'job.finished')[0]!.files).toHaveLength(1);
  });

  it('a file the host no longer holds (invalid) is not tried again: job.finished records it gone', async () => {
    fakeClock();
    const gone = new AgentError('invalid', 'the provider no longer holds this file');
    const { run, logged, media } = setup({ poll: [finished()], fetchFile: [gone] });
    await played(run());
    expect(media.of('fetchFile')).toHaveLength(1);
    expect(ofType(logged, 'job.finished')).toMatchObject([
      { status: 'finished', files: [], filesError: { kind: 'invalid', message: gone.message } },
    ]);
  });
});

describe('the job_* tools', () => {
  it('job_list, job_read and job_wait name each job’s kind; job_wait returns once the job is final', async () => {
    fakeClock();
    let id = '';
    const made = setup(
      {
        poll: [
          inProgress(),
          new PollFailure('auth', 'fal answered 401', { replied: true }),
          finished(),
        ],
      },
      {
        steps: [
          { type: 'toolCall', name: 'image_create', args: { prompt: 'p' } },
          callAfter('job_list', () => ({})),
          callAfter('job_read', () => ({ job_ids: [(id = made.jobId())] })),
          callAfter('job_wait', () => ({ job_ids: [id] })),
        ],
      },
    );
    await played(made.run());
    const [, list, read, waited] = made.answers();
    expect(list).toEqual({ jobs: [{ job_id: id, kind: 'image', status: 'in_progress' }] });
    expect(read).toEqual({ jobs: [{ job_id: id, kind: 'image', status: 'in_progress' }] });
    expect(waited).toMatchObject({
      jobs: [
        {
          job_id: id,
          kind: 'image',
          status: 'finished',
          files: [expect.stringContaining('/agent/') as unknown],
          cost: { usd: 0.04, source: 'estimated' },
        },
      ],
    });
  });

  it('job_wait answers in progress with the last error at its timeoutMs, and its timeout is capped at mediaWaitMs', async () => {
    fakeClock();
    let id = '';
    const made = setup(
      { poll: [new PollFailure('auth', 'fal answered 401', { replied: true })] },
      {
        steps: [
          { type: 'toolCall', name: 'image_create', args: { prompt: 'p' } },
          callAfter('job_wait', () => ({ job_ids: [(id = made.jobId())], timeoutMs: 30_000 })),
        ],
      },
    );
    const started = made.run();
    const { done } = reading(started);
    await waitFor(() => made.answers().length === 1, 'the job');
    await vi.advanceTimersByTimeAsync(29_000);
    expect(made.answers()).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1000);
    await waitFor(() => made.answers().length === 2, 'the wait’s answer');
    expect(made.answers()[1]).toEqual({
      jobs: [
        {
          job_id: id,
          kind: 'image',
          status: 'in_progress',
          last_error: { kind: 'auth', message: 'fal answered 401' },
        },
      ],
    });
    await started.kill();
    await done;
  });

  it('job_wait restarts the schedule at mediaPollMs', async () => {
    fakeClock();
    let id = '';
    const made = setup(
      { poll: [inProgress()] },
      {
        steps: [
          { type: 'toolCall', name: 'image_create', args: { prompt: 'p' } },
          { type: 'delay', ms: 60_000 },
          callAfter('job_wait', () => ({ job_ids: [(id = made.jobId())], timeoutMs: 1500 })),
        ],
      },
    );
    const started = made.run();
    const { done } = reading(started);
    await waitFor(() => made.answers().length === 1, 'the job');
    await vi.advanceTimersByTimeAsync(60_000);
    const before = made.media.of('poll').length;
    await vi.advanceTimersByTimeAsync(1500);
    await waitFor(() => made.answers().length === 2, 'the wait’s answer');
    const after = made.media
      .of('poll')
      .slice(before)
      .map((call) => call.at);
    expect(after).toEqual([61_000]);
    expect(id).not.toBe('');
    await started.kill();
    await done;
  });

  it('job_wait ends when the run stops', async () => {
    fakeClock();
    const made = setup(
      { poll: [inProgress()] },
      {
        steps: [
          { type: 'toolCall', name: 'image_create', args: { prompt: 'p' } },
          callAfter('job_wait', () => ({ job_ids: [made.jobId()] })),
        ],
      },
    );
    const started = made.run();
    const { done } = reading(started);
    await waitFor(() => made.media.of('poll').length > 0, 'a poll');
    await vi.advanceTimersByTimeAsync(5000);
    const stopped = started.stop({ timeoutMs: 100 });
    await vi.advanceTimersByTimeAsync(100);
    await stopped;
    await done;
    expect(made.logged.at(-1)).toMatchObject({ type: 'run.stopped', outcome: 'stopped' });
  });

  it('job_cancel sends one cancel; the job stays in progress', async () => {
    fakeClock();
    const made = setup(
      { poll: [inProgress()] },
      {
        steps: [
          { type: 'toolCall', name: 'image_create', args: { prompt: 'p' } },
          callAfter('job_cancel', () => ({ job_ids: [made.jobId()] })),
          callAfter('job_read', () => ({ job_ids: [made.jobId()] })),
        ],
      },
    );
    const started = made.run();
    const { done } = reading(started);
    await waitFor(() => made.answers().length === 3, 'the answers');
    expect(made.media.of('cancel')).toHaveLength(1);
    expect(made.answers()[2]).toMatchObject({ jobs: [{ status: 'in_progress' }] });
    await started.kill();
    await done;
  });

  it.each([
    ['job_read', { job_ids: ['image.fake-media.0.1.e30'] }],
    ['job_wait', { job_ids: ['image.fake-media.0.1.e30'] }],
    ['job_cancel', { job_ids: ['nonsense'] }],
  ])('%s refuses an id outside the run’s table', async (tool, args) => {
    fakeClock();
    const made = setup({}, { steps: [{ type: 'toolCall', name: tool, args }] });
    await played(made.run());
    expect(made.answers()).toEqual([{ refused: `invalid: unknown job ${args.job_ids[0]!}` }]);
    expect(made.media.calls).toEqual([]);
  });

  it('job_read shows a finished job’s files pending while their download fails, then gone on a 404', async () => {
    fakeClock();
    const made = setup(
      {
        poll: [finished()],
        fetchFile: [
          new AgentError('transient', 'stalled'),
          new AgentError('invalid', 'the provider no longer holds this file'),
        ],
      },
      {
        steps: [
          { type: 'toolCall', name: 'image_create', args: { prompt: 'p' } },
          { type: 'delay', ms: 500 },
          callAfter('job_read', () => ({ job_ids: [made.jobId()] })),
          { type: 'delay', ms: 2000 },
          callAfter('job_read', () => ({ job_ids: [made.jobId()] })),
        ],
      },
    );
    await played(made.run(), 250);
    expect(made.answers()[1]).toMatchObject({
      jobs: [{ status: 'finished', files: [], files_pending: true }],
    });
    expect(made.answers()[2]).toMatchObject({
      jobs: [
        {
          status: 'finished',
          files: [],
          files_error: { kind: 'invalid', message: 'the provider no longer holds this file' },
        },
      ],
    });
  });
});

describe('the run’s background polling', () => {
  it('a poll answering retryAfterMs 0 does not spin: the next polls keep the schedule', async () => {
    fakeClock();
    const made = setup({ poll: [inProgress(0), inProgress(0), inProgress(0), inProgress()] });
    const started = made.run();
    const { done } = reading(started);
    await waitFor(() => made.media.of('poll').length > 0, 'a poll');
    const first = made.media.of('poll')[0]!.at;
    await vi.advanceTimersByTimeAsync(15_000);
    expect(made.media.of('poll').map((call) => call.at - first)).toEqual([
      0, 1000, 3000, 7000, 15_000,
    ]);
    await started.kill();
    await done;
  });
});

describe('the run’s end', () => {
  it('a done run waits for its open jobs, at most mediaWaitMs, then names them; its cost is unknown', async () => {
    fakeClock();
    const made = setup({ poll: [inProgress()] });
    const started = made.run();
    const { events, done } = reading(started);
    await waitFor(() => made.media.of('poll').length > 0, 'a poll');
    await vi.advanceTimersByTimeAsync(defaults.mediaWaitMs - 1000);
    expect(made.logged.some((event) => event.type === 'run.stopped')).toBe(false);
    await vi.advanceTimersByTimeAsync(1000);
    await done;
    expect(final(events)).toEqual({
      type: 'done',
      text: 'drawn',
      usage: usage(10, 5),
      cost: { source: 'unknown' },
      openJobs: [made.jobId()],
    });
    expect(made.media.of('cancel')).toEqual([]);
  });

  it('a done run whose job finishes during the wait ends at once after job.finished', async () => {
    fakeClock();
    const made = setup({ poll: [inProgress(), inProgress(), finished()] });
    const events = await played(made.run());
    const order = made.logged.map((event) => event.type);
    expect(order.indexOf('job.finished')).toBeLessThan(order.indexOf('run.stopped'));
    expect(made.logged.at(-1)!.at).toBe(new Date(3000).toISOString());
    expect(final(events)).toMatchObject({ type: 'done' });
  });

  it('a done run whose files stay pending names them in pendingFiles', async () => {
    fakeClock();
    const made = setup({ poll: [finished()], fetchFile: [new AgentError('transient', 'stalled')] });
    const events = await played(made.run(), 10_000);
    expect(final(events)).toMatchObject({ type: 'done', pendingFiles: [made.jobId()] });
    expect(final(events)).not.toHaveProperty('openJobs');
    expect(ofType(made.logged, 'job.finished')).toEqual([]);
  });

  it('a kill during the done run’s wait ends it at once, with the job left open', async () => {
    fakeClock();
    const made = setup({ poll: [inProgress()] });
    const started = made.run();
    const { events, done } = reading(started);
    await waitFor(() => made.logged.some((event) => event.type === 'turn.finished'), 'the turn');
    await vi.advanceTimersByTimeAsync(5000);
    await started.kill();
    await done;
    expect(final(events)).toMatchObject({ type: 'done', openJobs: [made.jobId()] });
    expect(made.media.of('cancel')).toEqual([]);
  });

  it('a stop({ timeoutMs: 0 }) during the done run’s wait ends it at once, done, with the job left open', async () => {
    fakeClock();
    const made = setup({ poll: [inProgress()] });
    const started = made.run();
    const { events, done } = reading(started);
    await waitFor(() => made.logged.some((event) => event.type === 'turn.finished'), 'the turn');
    await vi.advanceTimersByTimeAsync(5000);
    const stopped = started.stop({ timeoutMs: 0 });
    await vi.advanceTimersByTimeAsync(0);
    expect(await settledNow(stopped)).toBe(true);
    await done;
    expect(final(events)).toMatchObject({ type: 'done', openJobs: [made.jobId()] });
    expect(made.media.of('cancel')).toEqual([]);
  });

  it('a stop with a positive timeoutMs during the done run’s wait ends it once that timeout passes', async () => {
    fakeClock();
    const made = setup({ poll: [inProgress()] });
    const started = made.run();
    const { events, done } = reading(started);
    await waitFor(() => made.logged.some((event) => event.type === 'turn.finished'), 'the turn');
    await vi.advanceTimersByTimeAsync(5000);
    const stopped = started.stop({ timeoutMs: 2000 });
    await vi.advanceTimersByTimeAsync(1999);
    expect(await settledNow(stopped)).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await settledNow(stopped)).toBe(true);
    await done;
    expect(final(events)).toMatchObject({ type: 'done', openJobs: [made.jobId()] });
    expect(made.media.of('cancel')).toEqual([]);
  });

  it('a job that finishes within a late stop’s timeoutMs is logged before the done run ends', async () => {
    fakeClock();
    const made = setup({ poll: [inProgress(), finished()] });
    const started = made.run();
    const { events, done } = reading(started);
    await waitFor(() => made.logged.some((event) => event.type === 'turn.finished'), 'the turn');
    const stopped = started.stop({ timeoutMs: 5000 });
    await vi.advanceTimersByTimeAsync(5000);
    await stopped;
    await done;
    const order = made.logged.map((event) => event.type);
    expect(order.indexOf('job.finished')).toBeGreaterThan(-1);
    expect(order.indexOf('job.finished')).toBeLessThan(order.indexOf('run.stopped'));
    expect(final(events)).toMatchObject({ type: 'done' });
    expect(final(events)).not.toHaveProperty('openJobs');
  });

  it.each(['stop', 'kill'] as const)(
    '%s leaves an open job open: no cancel, no job.finished',
    async (how) => {
      fakeClock();
      const made = setup(
        { poll: [inProgress()] },
        {
          steps: [
            { type: 'toolCall', name: 'image_create', args: { prompt: 'p' } },
            { type: 'hold' },
          ],
        },
      );
      const started = made.run();
      const { events, done } = reading(started);
      await waitFor(() => made.media.of('poll').length > 0, 'a poll');
      await (how === 'stop' ? started.stop({ timeoutMs: 0 }) : started.kill());
      await done;
      expect(final(events)).toMatchObject({ type: 'error', kind: 'aborted' });
      expect(made.media.of('cancel')).toEqual([]);
      expect(ofType(made.logged, 'job.finished')).toEqual([]);
      // Polling ends with the run.
      const polls = made.media.of('poll').length;
      await vi.advanceTimersByTimeAsync(60_000);
      expect(made.media.of('poll')).toHaveLength(polls);
    },
  );

  it.each(['stop', 'kill'] as const)(
    'a %s waits for a submit in flight, and the job it returns is logged before run.stopped',
    async (how) => {
      fakeClock();
      const made = setup(
        { poll: ['never'] },
        {
          steps: [
            { type: 'toolCall', name: 'image_create', args: { prompt: 'p' } },
            { type: 'hold' },
          ],
        },
      );
      const gate = made.media.hold('submit');
      const started = made.run();
      const { done } = reading(started);
      await waitFor(() => gate.held() === 1, 'the submit');
      const ended = how === 'stop' ? started.stop({ timeoutMs: 50 }) : started.kill();
      await vi.advanceTimersByTimeAsync(1000);
      expect(await settledNow(ended)).toBe(false);
      gate.release();
      await ended;
      await done;
      const order = made.logged.map((event) => event.type);
      expect(order.indexOf('job.submitted')).toBeGreaterThan(-1);
      expect(order.indexOf('job.submitted')).toBeLessThan(order.indexOf('run.stopped'));
      expect(made.media.of('cancel')).toEqual([]);
    },
  );

  it.each(['stop', 'kill'] as const)(
    'a %s waits for a submit that never answers at most mediaFailMs',
    async (how) => {
      fakeClock();
      const made = setup(
        { submit: ['never'] },
        {
          steps: [
            { type: 'toolCall', name: 'image_create', args: { prompt: 'p' } },
            { type: 'hold' },
          ],
        },
      );
      const started = made.run();
      const { done } = reading(started);
      await waitFor(() => made.media.of('submit').length === 1, 'the submit');
      const ended = how === 'stop' ? started.stop({ timeoutMs: 50 }) : started.kill();
      await vi.advanceTimersByTimeAsync(defaults.mediaFailMs - 1);
      expect(await settledNow(ended)).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      await ended;
      await done;
      expect(ofType(made.logged, 'job.submitted')).toEqual([]);
      expect(made.logged.at(-1)).toMatchObject({ type: 'run.stopped' });
    },
  );
});

describe('a continue', () => {
  /** A run killed with its job open, under a log directory; its polls answer finished once `later.on` is set. */
  async function killedWithJob(logDir: string, resumed: FakeAttempt[]) {
    const later = { on: false };
    const made = setup(
      { poll: [() => (later.on ? finished() : inProgress())] },
      {
        logDir,
        resumed,
        steps: [
          { type: 'toolCall', name: 'image_create', args: { prompt: 'p' } },
          { type: 'hold' },
        ],
      },
    );
    const first = made.run();
    const { done } = reading(first);
    await waitFor(() => made.media.of('poll').length > 0, 'a poll');
    await first.kill();
    await done;
    later.on = true;
    return { made, runId: first.runId, jobId: made.jobId(), polled: made.media.of('poll').length };
  }

  const resumedTurn = (steps: FakeStep[] = []): FakeAttempt => ({
    turns: [
      [
        ...steps,
        {
          type: 'turnEnd',
          text: 'resumed',
          usage: usage(1, 1),
          cost: { usd: 0.01, source: 'estimated' },
        },
      ],
    ],
  });

  it('rebuilds the table from the log, polls the open job and never submits', async () => {
    fakeClock();
    const logDir = scratch();
    let id = '';
    const { made, runId, jobId, polled } = await killedWithJob(logDir, [
      resumedTurn([
        callAfter('job_list', () => ({})),
        callAfter('job_wait', () => ({ job_ids: [id] })),
      ]),
    ]);
    id = jobId;
    const events = await played(made.run(runId));
    expect(made.media.of('poll').length).toBeGreaterThan(polled);
    expect(made.media.of('submit')).toHaveLength(1);
    expect(made.answers().slice(-2)).toMatchObject([
      { jobs: [{ job_id: jobId, kind: 'image' }] },
      { jobs: [{ job_id: jobId, kind: 'image', status: 'finished' }] },
    ]);
    expect(ofType(made.logged, 'job.submitted')).toHaveLength(1);
    expect(ofType(made.logged, 'job.finished')).toMatchObject([{ jobId, status: 'finished' }]);
    expect(final(events)).toMatchObject({ type: 'done', text: 'resumed' });
  });

  it('collects a video job its log holds: the job_* tools name its kind', async () => {
    fakeClock();
    const logDir = scratch();
    let id = '';
    const { made, runId, jobId } = await killedWithJob(logDir, [
      resumedTurn([callAfter('job_wait', () => ({ job_ids: [id] }))]),
    ]);
    const file = join(logDir, runId, 'events.jsonl');
    const video = jobId.replace(/^image\./, 'video.');
    writeFileSync(file, readFileSync(file, 'utf8').replaceAll(jobId, video));
    id = video;
    await played(made.run(runId));
    expect(made.answers().at(-1)).toMatchObject({
      jobs: [{ job_id: video, kind: 'video', status: 'finished' }],
    });
    expect(ofType(made.logged, 'job.finished')).toMatchObject([{ jobId: video }]);
  });

  it('is refused when the job’s provider is one no harness of the agent reaches', async () => {
    fakeClock();
    const logDir = scratch();
    const { runId } = await killedWithJob(logDir, []);
    const lacking = setup({}, { logDir, noAdapter: true });
    expect(() => lacking.run(runId)).toThrow(/fake-media/);
  });

  it('refuses a log 0.3.0 wrote for a media run', () => {
    const logDir = scratch();
    const runId = 'old-media-run';
    mkdirSync(join(logDir, runId));
    writeFileSync(
      join(logDir, runId, 'events.jsonl'),
      `${JSON.stringify({
        seq: 1,
        at: new Date(0).toISOString(),
        runId,
        type: 'run.started',
        continued: false,
        kind: 'media',
        harnesses: [{ harness: 'fake-k', access: 'apiKey', provider: 'fake-media' }],
        tools: [],
        tooling: 'none',
      })}\n`,
    );
    const made = setup({}, { logDir });
    expect(() => made.run(runId)).toThrow(/media run/);
  });
});

/** The temporary root a run folder path is under: the scratch directory the case made. */
function scratchRootOf(path: string): string {
  return path.slice(0, path.indexOf('/agent/'));
}
