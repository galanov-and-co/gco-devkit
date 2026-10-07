// image() (src/media.ts): a media run over a provider's queue. A text category is refused before anything is sent;
// the job's id and its three URLs are logged before any status read; the outputs go to the run folder; a job moves
// to the next cell only before the provider accepted it; a continue collects what was submitted and never submits
// again; a stop sends one cancel and a kill none. The provider is fal's on a `fetch` double (tests/fake/fal-queue.ts),
// under a test provider id: the core names no provider.
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createAgentFrom, type Agent, type Run } from '../../src/agent.js';
import type { Cost, MediaProvider, Registry, RoutingTable } from '../../src/contracts.js';
import { AgentError } from '../../src/errors.js';
import type { LogEvent, RunStreamEvent } from '../../src/events.js';
import { LOG_FILE, onEvent } from '../../src/log.js';
import { eventLogDir } from '../../src/log.server.js';
import { createFalMedia } from '../../src/providers/fal/media.js';
import { filterTable } from '../../src/routing.js';
import { collect, fakeSetup, hostInternals, reading, waitFor } from '../fake/agent.js';
import {
  ENDPOINT,
  JOB,
  OUTPUT_URL,
  PIXEL,
  bare,
  docs,
  falDouble,
  gated,
  probe,
  resultAt,
  type Broken,
  type FalDouble,
  type Frame,
  type Script,
} from '../fake/fal-queue.js';
import { fakeDeclaration } from '../fake/harness.js';
import { mediaProvider, testProvider } from '../fake/provider.js';
import { fakeTable } from '../fake/registry.js';

const KEY = 'key-of-the-agent';
const keyed = fakeDeclaration({ id: 'fake-k', auth: ['apiKey'], textProtocols: ['openai-chat'] });
const second = fakeDeclaration({ id: 'fake-m', auth: ['apiKey'], textProtocols: ['openai-chat'] });
const plain = fakeDeclaration({ id: 'fake-a' });

const TABLE: RoutingTable = {
  review: fakeTable['review']!,
  'image-high': {
    kind: 'media',
    cells: [
      { harness: 'fake-k', model: ENDPOINT, effort: 'high', priority: 0 },
      { harness: 'fake-m', model: ENDPOINT, effort: 'low', priority: 1 },
    ],
  },
};
const INPUT = { prompt: 'Redraw it.', images: [PIXEL] };

const dirs: string[] = [];
function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), 'agent-media-'));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

interface MediaSetup {
  readonly agent: Agent;
  readonly logged: LogEvent[];
  /** For each logged event, how many requests had been sent when it was logged. */
  readonly sentAt: number[];
  readonly tmpRoot: string;
}

interface SetupOptions {
  readonly fetch: typeof fetch;
  readonly sent?: readonly unknown[];
  /** The event log directory: a continue is a second setup over the same one. */
  readonly logDir?: string;
  readonly harnesses?: readonly ('fake-k' | 'fake-m' | 'fake-a')[];
  readonly provider?: (made: MediaProvider) => MediaProvider;
  readonly tmpRoot?: string;
  /** The provider the keyed harnesses' key is for; the media provider's by default. */
  readonly keyOn?: string;
}

function mediaSetup(options: SetupOptions): MediaSetup {
  const declarations = [keyed, second, plain];
  const registry: Registry = {
    build: 'server',
    harnesses: declarations,
    providers: [testProvider, mediaProvider],
    adapters: {},
    media: {
      'test-media': () => {
        const made = createFalMedia({ fetch: options.fetch });
        return options.provider?.(made) ?? made;
      },
    },
    table: TABLE,
    routes: filterTable(TABLE, declarations, 'server'),
  };
  const logged: LogEvent[] = [];
  const sentAt: number[] = [];
  const tmpRoot = options.tmpRoot ?? scratch();
  const auth = { provider: options.keyOn ?? 'test-media', apiKey: KEY };
  const agent = createAgentFrom(
    registry,
    {
      harnesses: Object.fromEntries(
        (options.harnesses ?? ['fake-k']).map((id) => [
          id,
          { auth: id === 'fake-a' ? 'subscription' : auth },
        ]),
      ),
      eventLog: [
        onEvent((event) => {
          logged.push(event);
          sentAt.push(options.sent?.length ?? 0);
        }),
        ...(options.logDir === undefined ? [] : [eventLogDir(options.logDir)]),
      ],
    } as never,
    { ...hostInternals, tmpRoot },
  );
  return { agent, logged, sentAt, tmpRoot };
}

const onDouble = (double: FalDouble, options: Partial<SetupOptions> = {}): MediaSetup =>
  mediaSetup({ fetch: double.fetch, sent: double.sent, ...options });

const ofType = <T extends LogEvent['type']>(logged: readonly LogEvent[], type: T) =>
  logged.filter((event): event is Extract<LogEvent, { type: T }> => event.type === type);
const typesOf = (logged: readonly LogEvent[]): string[] => logged.map((event) => event.type);
const last = (events: readonly RunStreamEvent[]): RunStreamEvent => events.at(-1)!;
const fileLines = (logDir: string, runId: string): LogEvent[] =>
  readFileSync(join(logDir, runId, LOG_FILE), 'utf8')
    .split('\n')
    .filter((line) => line !== '')
    .map((line) => JSON.parse(line) as LogEvent);

/** Reads the run until `type` is logged, calls `then` once, and reads on to the end. */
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

/** A job that stays in progress: the run waits on it until it is stopped. */
const WAITING: Script = { status: [probe.statusInProgress] };

/** The captured submit reply with three URLs under a path segment that no rebuild from the endpoint and id gives. */
const STAGED_BASE = `https://queue.fal.run/staged-4c1/openai/gpt-image-2.5/requests/${JOB.jobId}`;
const stagedSubmit: Frame = {
  ...probe.submit,
  body: {
    ...(probe.submit.body as Record<string, unknown>),
    status_url: `${STAGED_BASE}/status`,
    response_url: STAGED_BASE,
    cancel_url: `${STAGED_BASE}/cancel`,
  },
};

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

describe('image() on a media category', () => {
  it('logs the run, the attempt, the job and its end in order, and ends done with the files and the cost', async () => {
    const double = falDouble();
    const { agent, logged, tmpRoot } = onDouble(double);
    const run = agent.image({ input: INPUT, model: 'image-high' });
    const events = await collect(run);
    expect(typesOf(logged)).toEqual([
      'run.started',
      'model.attempted',
      'job.submitted',
      'job.finished',
      'run.stopped',
    ]);
    expect(logged[0]).toMatchObject({
      kind: 'media',
      continued: false,
      harnesses: [{ harness: 'fake-k', access: 'apiKey', provider: 'test-media' }],
      tools: [],
      tooling: 'none',
    });
    expect(logged[1]).toMatchObject({
      outcome: 'ok',
      category: 'image-high',
      harness: 'fake-k',
      model: ENDPOINT,
      effort: 'high',
    });
    expect(logged[2]).toMatchObject({ ...JOB });
    const files = ofType(logged, 'job.finished')[0]!.files;
    expect(logged[3]).toMatchObject({
      jobId: JOB.jobId,
      outcome: 'done',
      cost: { usd: 0.0053, source: 'estimated' },
    });
    expect(logged[3]).not.toHaveProperty('error');
    expect(logged[4]).toMatchObject({ outcome: 'done' });
    expect(last(events)).toEqual({
      type: 'done',
      text: '',
      files,
      usage: { input: 0, cached: 0, output: 0 },
      cost: { usd: 0.0053, source: 'estimated' },
    });
    // The stream carries every logged event, then the final one.
    expect(events.slice(0, -1)).toEqual(logged);
    // One output, copied into the run folder.
    expect(files).toHaveLength(1);
    // Named for its job, so two jobs of one run cannot write over each other.
    expect(files[0]!.startsWith(`${tmpRoot}/agent/${run.runId}/1-${JOB.jobId}-`)).toBe(true);
    expect(new Uint8Array(readFileSync(files[0]!))).toEqual(PIXEL);
  });

  it('sends the row’s endpoint and effort, and the input as the provider maps it', async () => {
    const double = falDouble();
    await collect(
      onDouble(double).agent.image({
        input: { ...INPUT, size: 'square' },
        model: 'image-high',
      }),
    );
    const submit = double.of('submit');
    expect(submit).toHaveLength(1);
    expect(submit[0]!.url).toBe(`https://queue.fal.run/${ENDPOINT}`);
    expect(submit[0]!.body).toMatchObject({
      prompt: 'Redraw it.',
      image_size: 'square',
      quality: 'high',
    });
  });

  it('logs job.submitted before any status read: only the submit had been sent', async () => {
    const double = falDouble();
    const { agent, logged, sentAt } = onDouble(double);
    await collect(agent.image({ input: INPUT, model: 'image-high' }));
    const at = logged.findIndex((event) => event.type === 'job.submitted');
    expect(double.sent.slice(0, sentAt[at]).map((request) => request.kind)).toEqual(['submit']);
    expect(double.of('status').length).toBeGreaterThanOrEqual(1);
  });

  it('every request to the provider carries the agent’s key, with decoys in the environment', async () => {
    for (const name of ['FAL_KEY', 'OPENROUTER_API_KEY', 'OPENAI_API_KEY', 'OPENAI_BASE_URL'])
      vi.stubEnv(name, `decoy-${name}`);
    const double = falDouble();
    await collect(onDouble(double).agent.image({ input: INPUT, model: 'image-high' }));
    const keyedRequests = double.sent.filter((request) => request.kind !== 'download');
    expect(keyedRequests.map((request) => request.kind)).toEqual([
      'submit',
      'status',
      'result',
      'pricing',
    ]);
    for (const request of keyedRequests)
      expect(request.headers['authorization']).toBe(`Key ${KEY}`);
    expect(JSON.stringify(double.sent)).not.toContain('decoy-');
  });

  it('an exact model is sent as it is, with its effort', async () => {
    const double = falDouble();
    const { agent, logged } = onDouble(double);
    const events = await collect(
      agent.image({ input: INPUT, model: { harness: 'fake-k', id: ENDPOINT, effort: 'low' } }),
    );
    expect(last(events)).toMatchObject({ type: 'done' });
    expect(logged[1]).toMatchObject({ harness: 'fake-k', model: ENDPOINT, effort: 'low' });
    expect(logged[1]).not.toHaveProperty('category');
    expect(double.of('submit')[0]!.body).toMatchObject({ quality: 'low' });
  });

  it('polls the status every second until it is completed', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const double = falDouble({
      status: [probe.statusInProgress, probe.statusInProgress, probe.statusCompleted],
    });
    const { events, done } = reading(
      onDouble(double).agent.image({ input: INPUT, model: 'image-high' }),
    );
    for (let step = 0; step < 20 && double.of('result').length === 0; step++)
      await vi.advanceTimersByTimeAsync(250);
    await vi.advanceTimersByTimeAsync(0);
    await done;
    expect(last(events)).toMatchObject({ type: 'done' });
    expect(double.of('status').map((request) => request.at)).toEqual([0, 1000, 2000]);
  });

  it('two jobs of one agent share one pricing read', async () => {
    const double = falDouble();
    const { agent } = onDouble(double);
    await collect(agent.image({ input: INPUT, model: 'image-high' }));
    const events = await collect(agent.image({ input: INPUT, model: 'image-high' }));
    expect(last(events)).toMatchObject({ cost: { usd: 0.0053, source: 'estimated' } });
    expect(double.of('pricing')).toHaveLength(1);
  });

  it('a cost the provider cannot give is unknown, never 0', async () => {
    const double = falDouble({ pricing: [bare(503)] });
    const { agent, logged } = onDouble(double);
    const events = await collect(agent.image({ input: INPUT, model: 'image-high' }));
    expect(last(events)).toMatchObject({ type: 'done', cost: { source: 'unknown' } });
    expect(last(events)).not.toHaveProperty('cost.usd');
    expect(ofType(logged, 'job.finished')[0]!.cost).toEqual({ source: 'unknown' });
  });
});

describe('image() refusals, before anything is logged or sent', () => {
  it('a text category on the default fake agent is refused with the kind’s message, not resolution’s', () => {
    const { agent, logged } = fakeSetup();
    let thrown: unknown;
    try {
      agent.image({ input: INPUT, model: 'review' });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(AgentError);
    expect((thrown as AgentError).kind).toBe('invalid');
    expect((thrown as AgentError).message).toBe('review is a text category; use run()');
    expect(logged).toEqual([]);
  });

  it('a text category sends no request on an agent that could send one', () => {
    const double = falDouble();
    const { agent, logged } = onDouble(double);
    expect(() => agent.image({ input: INPUT, model: 'review' })).toThrow(
      'review is a text category; use run()',
    );
    expect(double.sent).toEqual([]);
    expect(logged).toEqual([]);
  });

  it('a media category with no cell among the agent’s harnesses gets resolution’s refusal', () => {
    const { agent } = onDouble(falDouble(), { harnesses: ['fake-a'] });
    expect(() => agent.image({ input: INPUT, model: 'image-high' })).toThrow(
      "image-high has no model for this agent's harnesses",
    );
  });

  it('a name that is no category gets resolution’s refusal', () => {
    const { agent } = onDouble(falDouble());
    expect(() => agent.image({ input: INPUT, model: 'nope' })).toThrow(
      "nope has no model for this agent's harnesses",
    );
  });

  it('an exact model on a harness with no provider serving images is refused, naming it', () => {
    const double = falDouble();
    const { agent } = onDouble(double, { harnesses: ['fake-a', 'fake-k'] });
    expect(() => agent.image({ input: INPUT, model: { harness: 'fake-a', id: ENDPOINT } })).toThrow(
      'fake-a is not on a provider that serves image',
    );
    expect(double.sent).toEqual([]);
  });

  it('refuses a missing model, a missing input, a bad runId and a run in progress', async () => {
    const double = falDouble(WAITING);
    const { agent } = onDouble(double);
    expect(() => agent.image({ input: INPUT } as never)).toThrow(
      'image() needs a model: a media category, or { harness, id, effort }',
    );
    expect(() => agent.image({ model: 'image-high' } as never)).toThrow('image() needs an input');
    expect(() => agent.image({ input: INPUT, model: 'image-high', runId: '../x' })).toThrow(
      "runId '../x' must match",
    );
    expect(double.sent).toEqual([]);
    const run = agent.image({ input: INPUT, model: 'image-high', runId: 'busy' });
    expect(() => agent.image({ input: INPUT, model: 'image-high', runId: 'busy' })).toThrow(
      'run busy is in progress',
    );
    expect(() => agent.run({ input: 'x', model: 'review', runId: 'busy' })).toThrow(
      'run busy is in progress',
    );
    await run.kill();
    // The id is free again once the run's final event is produced.
    const again = agent.image({ input: INPUT, model: 'image-high', runId: 'busy' });
    await again.kill();
  });
});

describe('a submit that fails', () => {
  it.each([
    ['a 401', { status: 401, headers: {}, body: { detail: 'no' } }, 'auth'],
    ['a bare 503', bare(503), 'transient'],
    ['a thrown fetch', 'throw' as const, 'transient'],
    ['a 422', probe.failedMissing, 'invalid'],
  ])('%s with one cell ends the run in error after exactly one POST', async (_, reply, kind) => {
    const double = falDouble({ submit: [reply] });
    const { agent, logged } = onDouble(double);
    const events = await collect(agent.image({ input: INPUT, model: 'image-high' }));
    expect(typesOf(logged)).toEqual(['run.started', 'model.attempted', 'run.stopped']);
    expect(logged[1]).toMatchObject({ outcome: 'error', error: { kind }, harness: 'fake-k' });
    expect(logged[2]).toMatchObject({ outcome: 'error', error: { kind } });
    expect(last(events)).toMatchObject({
      type: 'error',
      kind,
      attempts: [{ harness: 'fake-k', model: ENDPOINT, effort: 'high', error: { kind } }],
    });
    expect(double.sent.map((request) => request.kind)).toEqual(['submit']);
  });

  it('an input the provider refuses ends invalid with no request', async () => {
    const double = falDouble();
    const { agent, logged } = onDouble(double);
    const events = await collect(agent.image({ input: { prompt: 'p' }, model: 'image-high' }));
    expect(last(events)).toMatchObject({
      type: 'error',
      kind: 'invalid',
      message: `${ENDPOINT} needs images`,
    });
    expect(typesOf(logged)).toEqual(['run.started', 'model.attempted', 'run.stopped']);
    expect(double.sent).toEqual([]);
  });

  it.each([
    ['transient', bare(503)],
    ['limit', docs.rateLimited429],
    ['auth', bare(401)],
  ] as [string, Frame][])(
    'a %s failure before the provider accepted the job moves to the next cell',
    async (kind, reply) => {
      const double = falDouble({ submit: [reply, probe.submit] });
      const { agent, logged } = onDouble(double, { harnesses: ['fake-k', 'fake-m'] });
      const events = await collect(agent.image({ input: INPUT, model: 'image-high' }));
      expect(last(events)).toMatchObject({ type: 'done' });
      expect(ofType(logged, 'model.attempted')).toMatchObject([
        { outcome: 'error', harness: 'fake-k', error: { kind } },
        { outcome: 'ok', harness: 'fake-m', effort: 'low' },
      ]);
      expect(double.of('submit')).toHaveLength(2);
      expect(ofType(logged, 'job.submitted')).toHaveLength(1);
    },
  );

  it('an invalid failure moves to no other cell', async () => {
    const double = falDouble({ submit: [probe.failedMissing, probe.submit] });
    const { agent } = onDouble(double, { harnesses: ['fake-k', 'fake-m'] });
    const events = await collect(agent.image({ input: INPUT, model: 'image-high' }));
    expect(last(events)).toMatchObject({ type: 'error', kind: 'invalid' });
    expect(double.of('submit')).toHaveLength(1);
  });

  it.each([
    ['names no job', { status: 'IN_QUEUE' }],
    [
      'names a URL off the queue',
      { ...(probe.submit.body as object), status_url: 'https://queue.fal.run.example/x' },
    ],
  ])(
    'a reply that %s is refused unknown on no further cell, with no job logged',
    async (_, body) => {
      const double = falDouble({ submit: [{ ...probe.submit, body }, probe.submit] });
      const { agent, logged } = onDouble(double, { harnesses: ['fake-k', 'fake-m'] });
      const events = await collect(agent.image({ input: INPUT, model: 'image-high' }));
      expect(last(events)).toMatchObject({ type: 'error', kind: 'unknown' });
      expect(double.sent.map((request) => request.kind)).toEqual(['submit']);
      expect(typesOf(logged)).toEqual(['run.started', 'model.attempted', 'run.stopped']);
    },
  );

  it('the last cell’s failure ends the run with every attempt listed', async () => {
    const double = falDouble({ submit: [bare(503), bare(401)] });
    const { agent } = onDouble(double, { harnesses: ['fake-k', 'fake-m'] });
    const events = await collect(agent.image({ input: INPUT, model: 'image-high' }));
    expect(last(events)).toMatchObject({
      type: 'error',
      kind: 'auth',
      attempts: [
        { harness: 'fake-k', error: { kind: 'transient' } },
        { harness: 'fake-m', error: { kind: 'auth' } },
      ],
    });
  });
});

const ZERO: Cost = { usd: 0, source: 'estimated' };

describe('a job that fails once the provider accepted it', () => {
  it.each([
    // The capture's reply bills 0 units, so the job cost 0 USD; the frames from fal's docs carry no such header.
    ['the captured 422 at the result', { result: [probe.failedMissing] }, 'invalid', ZERO],
    ['the documented 504 at the result', { result: [docs.generationTimeout504] }, 'transient'],
    ['a refusal at the result', { result: [docs.contentPolicy422] }, 'refusal'],
    ['the staged 404 at a status read', { status: [docs.requestError404] }, 'invalid'],
  ] as [string, Script, string, Cost?][])(
    '%s ends the job and the run %s, with no second submit though a cell is left',
    async (...[, script, kind, cost = { source: 'unknown' }]) => {
      const double = falDouble(script);
      const { agent, logged } = onDouble(double, { harnesses: ['fake-k', 'fake-m'] });
      const events = await collect(agent.image({ input: INPUT, model: 'image-high' }));
      expect(typesOf(logged)).toEqual([
        'run.started',
        'model.attempted',
        'job.submitted',
        'job.finished',
        'run.stopped',
      ]);
      expect(logged[3]).toMatchObject({
        jobId: JOB.jobId,
        outcome: 'error',
        files: [],
        cost,
        error: { kind },
      });
      expect(logged[4]).toMatchObject({ outcome: 'error', error: { kind } });
      expect(last(events)).toMatchObject({ type: 'error', kind });
      expect(double.of('submit')).toHaveLength(1);
    },
  );

  it('an act that throws after job.submitted leaves the event in the file', async () => {
    const logDir = scratch();
    const double = falDouble();
    const { agent } = onDouble(double, {
      logDir,
      provider: (made) => ({
        ...made,
        status: () => {
          throw new Error('the process went here');
        },
      }),
    });
    const run = agent.image({ input: INPUT, model: 'image-high' });
    const events = await collect(run);
    const lines = fileLines(logDir, run.runId);
    expect(lines.map((event) => event.type)).toEqual([
      'run.started',
      'model.attempted',
      'job.submitted',
      'job.finished',
      'run.stopped',
    ]);
    expect(lines[2]).toMatchObject({ ...JOB });
    expect(lines[3]).toMatchObject({ outcome: 'error', error: { kind: 'unknown' } });
    expect(last(events)).toMatchObject({ type: 'error', kind: 'unknown' });
    expect(double.sent.map((request) => request.kind)).toEqual(['submit']);
  });

  it('outputs that cannot be written end the job in error, naming the cause', async () => {
    const double = falDouble();
    // The run folder's root is a file, so nothing can be made under it.
    const root = join(scratch(), 'a-file');
    writeFileSync(root, 'x');
    const { agent, logged } = mediaSetup({ fetch: double.fetch, tmpRoot: root });
    const events = await collect(agent.image({ input: INPUT, model: 'image-high' }));
    expect(last(events)).toMatchObject({ type: 'error', kind: 'unknown' });
    expect(ofType(logged, 'job.finished')[0]).toMatchObject({ outcome: 'error', files: [] });
    expect(ofType(logged, 'job.finished')[0]!.error?.message).toContain(
      'outputs could not be written',
    );
  });
});

describe('stop() and kill()', () => {
  it.each([
    ['202 CANCELLATION_REQUESTED', probe.cancelRequested],
    ['400 ALREADY_COMPLETED', probe.cancelCompleted],
    ['a network failure', 'throw' as const],
    ['a 503', bare(503)],
    ['a 404', bare(404)],
  ])(
    'a stop whose cancel is answered %s sends one PUT, logs no job.finished and ends stopped',
    async (_, reply) => {
      const double = falDouble({ ...WAITING, cancel: [reply] });
      const { agent, logged } = onDouble(double);
      const run = agent.image({ input: INPUT, model: 'image-high' });
      const events = await collectUntil(run, 'job.submitted', () => run.stop());
      expect(double.of('cancel').map((request) => [request.method, request.url])).toEqual([
        ['PUT', JOB.cancelUrl],
      ]);
      expect(double.of('cancel')[0]!.headers['authorization']).toBe(`Key ${KEY}`);
      expect(ofType(logged, 'job.finished')).toEqual([]);
      expect(logged.at(-1)).toMatchObject({
        type: 'run.stopped',
        outcome: 'stopped',
        error: { kind: 'aborted' },
      });
      expect(last(events)).toMatchObject({
        type: 'error',
        kind: 'aborted',
        message: `run ${run.runId} stopped`,
      });
      expect(double.of('result')).toEqual([]);
      // Nothing is read after the cancel.
      expect(double.sent.at(-1)!.kind).toBe('cancel');
    },
  );

  it('a stop resolves with the final event, and a second stop or a kill changes nothing', async () => {
    const double = falDouble(WAITING);
    const { agent, logged } = onDouble(double);
    const run = agent.image({ input: INPUT, model: 'image-high' });
    const { events, done } = reading(run);
    await waitFor(() => double.of('status').length > 0, 'a status read');
    await run.stop();
    expect(events.at(-1)).toMatchObject({ type: 'error', kind: 'aborted' });
    await run.stop();
    await run.kill();
    await done;
    expect(double.of('cancel')).toHaveLength(1);
    expect(ofType(logged, 'run.stopped')).toMatchObject([{ outcome: 'stopped' }]);
  });

  it('a stop on a provider whose cancel rejects ends stopped all the same', async () => {
    const double = falDouble(WAITING);
    let cancels = 0;
    const { agent, logged } = onDouble(double, {
      provider: (made) => ({
        ...made,
        cancel: () => {
          cancels += 1;
          return Promise.reject(new Error('the cancel was refused'));
        },
      }),
    });
    const run = agent.image({ input: INPUT, model: 'image-high' });
    const events = await collectUntil(run, 'job.submitted', () => run.stop());
    expect(cancels).toBe(1);
    expect(logged.at(-1)).toMatchObject({ type: 'run.stopped', outcome: 'stopped' });
    expect(last(events)).toMatchObject({
      type: 'error',
      kind: 'aborted',
      message: `run ${run.runId} stopped`,
    });
  });

  it('a kill sends no cancel, logs no job.finished and ends killed', async () => {
    const double = falDouble(WAITING);
    const { agent, logged } = onDouble(double);
    const run = agent.image({ input: INPUT, model: 'image-high' });
    const events = await collectUntil(run, 'job.submitted', () => run.kill());
    expect(double.of('cancel')).toEqual([]);
    expect(ofType(logged, 'job.finished')).toEqual([]);
    expect(logged.at(-1)).toMatchObject({ type: 'run.stopped', outcome: 'killed' });
    expect(last(events)).toMatchObject({
      type: 'error',
      kind: 'aborted',
      message: `run ${run.runId} killed`,
    });
  });

  it('a stop while a status read is in flight ends without waiting out the poll', async () => {
    const double = falDouble(WAITING);
    const gate = gated(double.fetch, 'GET');
    const { agent, logged } = mediaSetup({ fetch: gate.fetch, sent: double.sent });
    const run = agent.image({ input: INPUT, model: 'image-high' });
    const { events, done } = reading(run);
    await waitFor(() => gate.held() === 1, 'the status read to be held');
    vi.useFakeTimers();
    const stopped = run.stop();
    gate.release();
    // No timer is advanced: a wait for the poll interval would never end here.
    await stopped;
    await done;
    expect(events.at(-1)).toMatchObject({ type: 'error', kind: 'aborted' });
    expect(double.of('cancel')).toHaveLength(1);
    expect(logged.at(-1)).toMatchObject({ type: 'run.stopped', outcome: 'stopped' });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('a status read that answers pending after a stop starts no wait for the next poll', async () => {
    const double = falDouble(WAITING);
    let release = (): void => undefined;
    let held = 0;
    const { agent, logged } = onDouble(double, {
      // A provider that does not notice the abort: its read answers as if nothing had happened.
      provider: (made) => ({
        ...made,
        status: () => {
          held++;
          return new Promise((resolve) => {
            release = () => resolve('pending');
          });
        },
      }),
    });
    const run = agent.image({ input: INPUT, model: 'image-high' });
    const { events, done } = reading(run);
    await waitFor(() => held === 1, 'the status read to be held');
    vi.useFakeTimers();
    const stopped = run.stop();
    release();
    // No timer is advanced: a wait for the poll interval would never end here.
    await stopped;
    await done;
    expect(held).toBe(1);
    expect(vi.getTimerCount()).toBe(0);
    expect(events.at(-1)).toMatchObject({ type: 'error', kind: 'aborted' });
    expect(logged.at(-1)).toMatchObject({ type: 'run.stopped', outcome: 'stopped' });
  });

  it('a result that is read after a stop is not logged, and its files are not written', async () => {
    const double = falDouble();
    let release = (): void => undefined;
    let held = 0;
    const { agent, logged, tmpRoot } = onDouble(double, {
      // A provider that does not notice the abort: the result it was reading arrives all the same.
      provider: (made) => ({
        ...made,
        result: () => {
          held++;
          return new Promise((resolve) => {
            release = () =>
              resolve({
                read: true,
                files: [{ name: 'late.png', url: 'https://v3.fal.media/late.png', data: PIXEL }],
                cost: { usd: 1, source: 'estimated' },
              });
          });
        },
      }),
    });
    const run = agent.image({ input: INPUT, model: 'image-high' });
    const { events, done } = reading(run);
    await waitFor(() => held === 1, 'the result read to be held');
    const stopped = run.stop();
    release();
    await stopped;
    await done;
    expect(ofType(logged, 'job.finished')).toEqual([]);
    expect(logged.at(-1)).toMatchObject({ type: 'run.stopped', outcome: 'stopped' });
    expect(events.at(-1)).toMatchObject({ type: 'error', kind: 'aborted' });
    expect(existsSync(join(tmpRoot, 'agent', run.runId))).toBe(false);
    // The job is the stop's to cancel: it was never finished.
    expect(double.of('cancel')).toHaveLength(1);
  });

  it('a stop while the submit is in flight logs the job the provider accepted, then cancels it', async () => {
    const double = falDouble(WAITING);
    const gate = gated(double.fetch, 'POST');
    const { agent, logged } = mediaSetup({ fetch: gate.fetch, sent: double.sent });
    const run = agent.image({ input: INPUT, model: 'image-high' });
    const { events, done } = reading(run);
    await waitFor(() => gate.held() === 1, 'the submit to be held');
    const stopped = run.stop();
    gate.release();
    await stopped;
    await done;
    expect(typesOf(logged)).toEqual([
      'run.started',
      'model.attempted',
      'job.submitted',
      'run.stopped',
    ]);
    expect(double.sent.map((request) => request.kind)).toEqual(['submit', 'cancel']);
    expect(double.of('cancel')[0]!.url).toBe(JOB.cancelUrl);
    expect(events.at(-1)).toMatchObject({ type: 'error', kind: 'aborted' });
  });

  it('a stop while the submit is in flight and fails cancels nothing and tries no other cell', async () => {
    const double = falDouble({ submit: [bare(503), probe.submit] });
    const gate = gated(double.fetch, 'POST');
    const { agent, logged } = mediaSetup({
      fetch: gate.fetch,
      sent: double.sent,
      harnesses: ['fake-k', 'fake-m'],
    });
    const run = agent.image({ input: INPUT, model: 'image-high' });
    const { done } = reading(run);
    await waitFor(() => gate.held() === 1, 'the submit to be held');
    const stopped = run.stop();
    gate.release();
    await stopped;
    await done;
    expect(double.sent.map((request) => request.kind)).toEqual(['submit']);
    expect(logged.at(-1)).toMatchObject({ type: 'run.stopped', outcome: 'stopped' });
  });
});

describe('every request of a media run has an end', () => {
  it('a kill while the submit is in flight waits for it and logs the job the provider accepted, uncancelled', async () => {
    const double = falDouble(WAITING);
    const gate = gated(double.fetch, 'POST');
    const { agent, logged } = mediaSetup({ fetch: gate.fetch, sent: double.sent });
    const run = agent.image({ input: INPUT, model: 'image-high' });
    const { events, done } = reading(run);
    await waitFor(() => gate.held() === 1, 'the submit to be held');
    const killed = run.kill();
    expect(await settledNow(killed)).toBe(false);
    expect(typesOf(logged)).toEqual(['run.started']);
    gate.release();
    await killed;
    await done;
    expect(typesOf(logged)).toEqual([
      'run.started',
      'model.attempted',
      'job.submitted',
      'run.stopped',
    ]);
    expect(ofType(logged, 'job.submitted')[0]).toMatchObject(JOB);
    expect(double.sent.map((request) => request.kind)).toEqual(['submit']);
    expect(events.at(-1)).toMatchObject({ type: 'error', kind: 'aborted' });
  });

  it('a stop then a kill while the submit is in flight: the job the provider accepted is sent its one cancel, whose reply is not waited for', async () => {
    fakeClock();
    const double = falDouble({ ...WAITING, cancel: ['never'] });
    const gate = gated(double.fetch, 'POST');
    const { agent, logged } = mediaSetup({ fetch: gate.fetch, sent: double.sent });
    const run = agent.image({ input: INPUT, model: 'image-high' });
    const { done } = reading(run);
    await waitFor(() => gate.held() === 1, 'the submit to be held');
    const stopped = run.stop();
    const killed = run.kill();
    expect(await settledNow(stopped)).toBe(false);
    gate.release();
    // No timer is advanced: the cancel never answers, and nothing waits for it.
    await stopped;
    await killed;
    await done;
    expect(typesOf(logged)).toEqual([
      'run.started',
      'model.attempted',
      'job.submitted',
      'run.stopped',
    ]);
    expect(double.sent.map((request) => request.kind)).toEqual(['submit', 'cancel']);
    expect(double.of('cancel')[0]!.url).toBe(JOB.cancelUrl);
    expect(logged.at(-1)).toMatchObject({ type: 'run.stopped', outcome: 'stopped' });
    // The cancel is given up with every other request, 60 s after it was sent.
    expect(vi.getTimerCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(['stop', 'kill'] as const)(
    'a %s while the submit never answers ends when the submit is given up, at 60 s: one POST, no job',
    async (how) => {
      fakeClock();
      const double = falDouble({ submit: ['never'] });
      const { agent, logged } = onDouble(double, { harnesses: ['fake-k', 'fake-m'] });
      const run = agent.image({ input: INPUT, model: 'image-high' });
      const { events, done } = reading(run);
      await waitFor(() => double.of('submit').length === 1, 'the submit');
      const ended = run[how]();
      await vi.advanceTimersByTimeAsync(59_999);
      expect(await settledNow(ended)).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      await ended;
      await done;
      expect(double.sent.map((request) => request.kind)).toEqual(['submit']);
      expect(typesOf(logged)).toEqual(['run.started', 'model.attempted', 'run.stopped']);
      expect(ofType(logged, 'model.attempted')[0]).toMatchObject({
        outcome: 'error',
        error: { kind: 'transient', message: 'the submit to fal had no reply for 60 s' },
      });
      expect(logged.at(-1)).toMatchObject({ outcome: how === 'stop' ? 'stopped' : 'killed' });
      expect(events.at(-1)).toMatchObject({ type: 'error', kind: 'aborted' });
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it('a stop whose cancel never answers ends stopped when the cancel is given up, at 60 s', async () => {
    const double = falDouble({ ...WAITING, cancel: ['never'] });
    const { agent, logged } = onDouble(double);
    const run = agent.image({ input: INPUT, model: 'image-high' });
    const { events, done } = reading(run);
    await waitFor(() => double.of('status').length > 0, 'a status read');
    fakeClock();
    const stopped = run.stop();
    await waitFor(() => double.of('cancel').length === 1, 'the cancel');
    await vi.advanceTimersByTimeAsync(59_999);
    expect(await settledNow(stopped)).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await stopped;
    await done;
    expect(logged.at(-1)).toMatchObject({ type: 'run.stopped', outcome: 'stopped' });
    expect(events.at(-1)).toMatchObject({ type: 'error', kind: 'aborted' });
    expect(double.of('cancel')).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('a kill during a stop whose cancel never answers ends the run at once, stopped, and the cancel sent is left to its own end', async () => {
    const double = falDouble({ ...WAITING, cancel: ['never'] });
    const { agent, logged } = onDouble(double);
    const run = agent.image({ input: INPUT, model: 'image-high' });
    const { done } = reading(run);
    await waitFor(() => double.of('status').length > 0, 'a status read');
    fakeClock();
    const stopped = run.stop();
    await waitFor(() => double.of('cancel').length === 1, 'the cancel');
    expect(await settledNow(stopped)).toBe(false);
    // No timer is advanced.
    await run.kill();
    await stopped;
    await done;
    expect(logged.at(-1)).toMatchObject({ type: 'run.stopped', outcome: 'stopped' });
    expect(double.of('cancel')).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(['stop', 'kill'] as const)(
    'a %s while the pricing read never answers ends at once, the job unfinished',
    async (how) => {
      const double = falDouble({ pricing: ['never'] });
      const { agent, logged } = onDouble(double);
      const run = agent.image({ input: INPUT, model: 'image-high' });
      const { events, done } = reading(run);
      await waitFor(() => double.of('pricing').length === 1, 'the pricing read');
      fakeClock();
      // No timer is advanced: the run does not wait for the price.
      await run[how]();
      await done;
      expect(ofType(logged, 'job.finished')).toEqual([]);
      expect(logged.at(-1)).toMatchObject({ outcome: how === 'stop' ? 'stopped' : 'killed' });
      expect(events.at(-1)).toMatchObject({ type: 'error', kind: 'aborted' });
      expect(double.of('cancel')).toHaveLength(how === 'stop' ? 1 : 0);
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it('a job whose pricing read never answers ends done at 60 s with an unknown cost', async () => {
    fakeClock();
    const double = falDouble({ pricing: ['never'] });
    const { agent, logged } = onDouble(double);
    const { events, done } = reading(agent.image({ input: INPUT, model: 'image-high' }));
    await waitFor(() => double.of('pricing').length === 1, 'the pricing read');
    await vi.advanceTimersByTimeAsync(60_000);
    await done;
    expect(events.at(-1)).toMatchObject({ type: 'done', cost: { source: 'unknown' } });
    expect(ofType(logged, 'job.finished')).toMatchObject([{ outcome: 'done' }]);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('a submit whose acceptance is not known', () => {
  const unread: Broken = { status: 200, broken: 'fails' };

  it.each([
    ['a thrown fetch', 'throw' as const, 'the submit to fal failed at the connection'],
    ['a reply whose body cannot be read', unread, 'the submit to fal failed at the connection'],
  ])('%s moves to no next cell: one POST, transient', async (_, reply, message) => {
    const double = falDouble({ submit: [reply, probe.submit] });
    const { agent, logged } = onDouble(double, { harnesses: ['fake-k', 'fake-m'] });
    const events = await collect(agent.image({ input: INPUT, model: 'image-high' }));
    expect(last(events)).toMatchObject({ type: 'error', kind: 'transient', message });
    expect(last(events)).toMatchObject({ attempts: [{ harness: 'fake-k' }] });
    expect(double.of('submit')).toHaveLength(1);
    expect(ofType(logged, 'model.attempted')).toMatchObject([
      { outcome: 'error', harness: 'fake-k', error: { kind: 'transient' } },
    ]);
    expect(ofType(logged, 'job.submitted')).toEqual([]);
  });

  it('a submit that never answers moves to no next cell: given up at 60 s, one POST, transient', async () => {
    fakeClock();
    const double = falDouble({ submit: ['never', probe.submit] });
    const { agent } = onDouble(double, { harnesses: ['fake-k', 'fake-m'] });
    const { events, done } = reading(agent.image({ input: INPUT, model: 'image-high' }));
    await waitFor(() => double.of('submit').length === 1, 'the submit');
    await vi.advanceTimersByTimeAsync(60_000);
    await done;
    expect(events.at(-1)).toMatchObject({
      type: 'error',
      kind: 'transient',
      message: 'the submit to fal had no reply for 60 s',
    });
    expect(double.of('submit')).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('the cost of a job that ended in error', () => {
  it('a 422 at the result billing 0 units is logged with a cost of 0 USD, estimated', async () => {
    const double = falDouble({ result: [probe.failedMissing] });
    const { agent, logged } = onDouble(double);
    const events = await collect(agent.image({ input: INPUT, model: 'image-high' }));
    expect(last(events)).toMatchObject({ type: 'error', kind: 'invalid' });
    expect(ofType(logged, 'job.finished')).toMatchObject([
      { outcome: 'error', cost: { usd: 0, source: 'estimated' }, error: { kind: 'invalid' } },
    ]);
  });

  it('an error reply with no billable-units header leaves the cost unknown', async () => {
    const double = falDouble({ result: [{ ...probe.failedMissing, headers: {} }] });
    const { agent, logged } = onDouble(double);
    await collect(agent.image({ input: INPUT, model: 'image-high' }));
    expect(ofType(logged, 'job.finished')[0]!.cost).toEqual({ source: 'unknown' });
  });

  it.each([
    ['a result with no images', { result: [{ ...probe.result, body: { images: [] } }] }],
    ['a result whose image URL is not https', { result: [resultAt('http://v3.fal.media/x.png')] }],
    [
      'a status fal does not document',
      { status: [{ ...probe.result, body: { status: 'PAUSED' } }] },
    ],
  ] as [string, Script][])(
    '%s ends the job unknown with an unknown cost and no price read, though its reply bills units',
    async (_, script) => {
      const double = falDouble(script);
      const { agent, logged } = onDouble(double);
      const events = await collect(agent.image({ input: INPUT, model: 'image-high' }));
      expect(last(events)).toMatchObject({ type: 'error', kind: 'unknown' });
      expect(ofType(logged, 'job.finished')).toMatchObject([
        { outcome: 'error', error: { kind: 'unknown' } },
      ]);
      expect(ofType(logged, 'job.finished')[0]!.cost).toEqual({ source: 'unknown' });
      expect(double.of('pricing')).toEqual([]);
    },
  );
});

describe('a job its reads’ 60 s without a reply ended', () => {
  it('is logged finished in error, its URLs stay in the log, and a continue sends nothing for it', async () => {
    fakeClock();
    const logDir = scratch();
    const double = falDouble({ status: [bare(503)] });
    const first = onDouble(double, { logDir });
    const run = first.agent.image({ input: INPUT, model: 'image-high' });
    const { events, done } = reading(run);
    await waitFor(() => double.of('status').length === 1, 'the first status read');
    await vi.advanceTimersByTimeAsync(60_000);
    await done;
    expect(events.at(-1)).toMatchObject({ type: 'error', kind: 'transient' });
    expect(ofType(first.logged, 'job.finished')).toMatchObject([
      { outcome: 'error', error: { kind: 'transient' }, cost: { source: 'unknown' } },
    ]);
    expect(double.of('cancel')).toEqual([]);
    const kept = fileLines(logDir, run.runId).filter((event) => event.type === 'job.submitted');
    expect(kept).toMatchObject([JOB]);
    vi.useRealTimers();
    const again = falDouble();
    const second = onDouble(again, { logDir });
    const continued = await collect(second.agent.image({ runId: run.runId }));
    expect(last(continued)).toEqual(events.at(-1));
    expect(again.sent).toEqual([]);
  });
});

describe('continuing a media run', () => {
  /** A run killed right after its job was submitted on the staged URLs, as a process that died would leave it. */
  async function killedRun(logDir: string): Promise<{ runId: string; first: FalDouble }> {
    const first = falDouble({ ...WAITING, submit: [stagedSubmit] });
    const { agent, logged } = onDouble(first, { logDir });
    const run = agent.image({ input: INPUT, model: 'image-high' });
    await collectUntil(run, 'job.submitted', () => run.kill());
    expect(ofType(logged, 'job.submitted')[0]).toMatchObject({
      jobId: JOB.jobId,
      endpoint: ENDPOINT,
      statusUrl: `${STAGED_BASE}/status`,
      responseUrl: STAGED_BASE,
      cancelUrl: `${STAGED_BASE}/cancel`,
    });
    expect(ofType(logged, 'job.finished')).toEqual([]);
    return { runId: run.runId, first };
  }

  it('job.submitted holds the three URLs the submit returned, and they reach the file', async () => {
    const logDir = scratch();
    const { runId } = await killedRun(logDir);
    const lines = fileLines(logDir, runId);
    expect(lines.map((event) => event.type)).toEqual([
      'run.started',
      'model.attempted',
      'job.submitted',
      'run.stopped',
    ]);
    expect(lines[2]).toMatchObject({ statusUrl: `${STAGED_BASE}/status` });
  });

  it('a fresh agent over the same log collects the job from exactly the logged URLs, with no second submit', async () => {
    const logDir = scratch();
    const { runId } = await killedRun(logDir);
    const double = falDouble({
      status: [probe.statusInProgress, probe.statusCompleted],
    });
    vi.useFakeTimers();
    const { agent, logged, tmpRoot } = onDouble(double, { logDir });
    const { events, done } = reading(agent.image({ runId }));
    for (let step = 0; step < 20 && double.of('result').length === 0; step++)
      await vi.advanceTimersByTimeAsync(250);
    await vi.advanceTimersByTimeAsync(0);
    vi.useRealTimers();
    await done;
    expect(typesOf(logged)).toEqual(['run.started', 'job.finished', 'run.stopped']);
    expect(logged[0]).toMatchObject({ kind: 'media', continued: true });
    const finished = ofType(logged, 'job.finished')[0]!;
    expect(finished).toMatchObject({
      jobId: JOB.jobId,
      outcome: 'done',
      cost: { usd: 0.0053, source: 'estimated' },
    });
    expect(finished.files).toHaveLength(1);
    expect(finished.files[0]!.startsWith(`${tmpRoot}/agent/${runId}/`)).toBe(true);
    expect(new Uint8Array(readFileSync(finished.files[0]!))).toEqual(PIXEL);
    expect(events.at(-1)).toMatchObject({ type: 'done', files: finished.files });
    expect(double.of('submit')).toEqual([]);
    expect(double.of('status').map((request) => request.url)).toEqual([
      `${STAGED_BASE}/status`,
      `${STAGED_BASE}/status`,
    ]);
    expect(double.of('result').map((request) => request.url)).toEqual([STAGED_BASE]);
    expect(double.sent.map((request) => request.kind)).toEqual([
      'status',
      'status',
      'result',
      'download',
      'pricing',
    ]);
    expect(double.of('download')[0]!.url).toBe(OUTPUT_URL);
    // The file holds the whole run: the first process's events, then the continue's.
    expect(fileLines(logDir, runId).map((event) => event.type)).toEqual([
      'run.started',
      'model.attempted',
      'job.submitted',
      'run.stopped',
      'run.started',
      'job.finished',
      'run.stopped',
    ]);
  });

  it('a continue given an input and a model again still submits nothing', async () => {
    const logDir = scratch();
    const { runId } = await killedRun(logDir);
    const double = falDouble();
    const { agent } = onDouble(double, { logDir });
    const events = await collect(agent.image({ input: INPUT, model: 'image-high', runId }));
    expect(last(events)).toMatchObject({ type: 'done' });
    expect(double.of('submit')).toEqual([]);
  });

  it('a stop during the continue sends exactly one PUT, to the logged cancelUrl, and the run ends stopped', async () => {
    const logDir = scratch();
    const { runId, first } = await killedRun(logDir);
    expect(first.of('cancel')).toEqual([]);
    const double = falDouble(WAITING);
    const { agent, logged } = onDouble(double, { logDir });
    const run = agent.image({ runId });
    const { events, done } = reading(run);
    await waitFor(() => double.of('status').length > 0, 'a status read');
    await run.stop();
    await done;
    expect(double.of('cancel').map((request) => [request.method, request.url])).toEqual([
      ['PUT', `${STAGED_BASE}/cancel`],
    ]);
    expect(double.of('submit')).toEqual([]);
    expect(ofType(logged, 'job.finished')).toEqual([]);
    expect(logged.at(-1)).toMatchObject({ type: 'run.stopped', outcome: 'stopped' });
    expect(events.at(-1)).toMatchObject({ type: 'error', kind: 'aborted' });
  });

  it('a stopped run is continued too: the job is collected, whatever the cancel did', async () => {
    const logDir = scratch();
    const first = falDouble(WAITING);
    const one = onDouble(first, { logDir });
    const run = one.agent.image({ input: INPUT, model: 'image-high' });
    await collectUntil(run, 'job.submitted', () => run.stop());
    const double = falDouble();
    const two = onDouble(double, { logDir });
    const events = await collect(two.agent.image({ runId: run.runId }));
    expect(last(events)).toMatchObject({ type: 'done' });
    expect(ofType(two.logged, 'job.finished')).toMatchObject([{ outcome: 'done' }]);
    expect(double.of('submit')).toEqual([]);
    expect(double.of('cancel')).toEqual([]);
  });

  it('a continue with a job to collect on an agent no harness of which reaches an image provider is refused', async () => {
    const logDir = scratch();
    const { runId } = await killedRun(logDir);
    const double = falDouble();
    const { agent } = onDouble(double, { logDir, keyOn: testProvider.id });
    expect(() => agent.image({ runId })).toThrow(
      `run ${runId} cannot continue: no harness is on a provider that serves image`,
    );
    expect(double.sent).toEqual([]);
  });

  it('a collected job that failed ends the continue with the mapped outcome', async () => {
    const logDir = scratch();
    const { runId } = await killedRun(logDir);
    const double = falDouble({ result: [probe.failedMissing] });
    const { agent, logged } = onDouble(double, { logDir });
    const events = await collect(agent.image({ runId }));
    expect(last(events)).toMatchObject({ type: 'error', kind: 'invalid' });
    expect(ofType(logged, 'job.finished')).toMatchObject([
      { outcome: 'error', error: { kind: 'invalid' } },
    ]);
  });

  it('a run whose job is finished continues to the same end with no request', async () => {
    const logDir = scratch();
    const first = onDouble(falDouble(), { logDir });
    const run = first.agent.image({ input: INPUT, model: 'image-high' });
    const before = last(await collect(run));
    const double = falDouble();
    const { agent, logged } = onDouble(double, { logDir });
    const events = await collect(agent.image({ runId: run.runId }));
    expect(last(events)).toEqual(before);
    expect(typesOf(logged)).toEqual(['run.started', 'run.stopped']);
    expect(double.sent).toEqual([]);
  });

  it('a run whose only attempt failed has nothing to collect: with an input it submits, without one it is refused', async () => {
    const logDir = scratch();
    const first = onDouble(falDouble({ submit: [bare(503)] }), { logDir });
    const run = first.agent.image({ input: INPUT, model: 'image-high' });
    expect(last(await collect(run))).toMatchObject({ type: 'error', kind: 'transient' });
    const double = falDouble();
    const { agent, logged } = onDouble(double, { logDir });
    expect(() => agent.image({ runId: run.runId })).toThrow(
      `run ${run.runId} has no job to collect: pass input and model to submit one`,
    );
    const events = await collect(
      agent.image({ input: INPUT, model: 'image-high', runId: run.runId }),
    );
    expect(last(events)).toMatchObject({ type: 'done' });
    expect(logged[0]).toMatchObject({ continued: true });
    expect(double.of('submit')).toHaveLength(1);
  });

  it('refuses a run with no log, an agent run’s log, and an agent that lacks the run’s harness', async () => {
    const logDir = scratch();
    const { runId } = await killedRun(logDir);
    const double = falDouble();
    expect(() => onDouble(double, { logDir }).agent.image({ runId: 'never-ran' })).toThrow(
      'run never-ran has no log to continue: image() needs input and model',
    );
    expect(() =>
      onDouble(double, { logDir, harnesses: ['fake-m'] }).agent.image({ runId }),
    ).toThrow(`run ${runId} cannot continue: it ran on harness fake-k, which this agent lacks`);
    expect(() =>
      onDouble(double, { logDir }).agent.run({ input: 'x', model: 'review', runId }),
    ).toThrow(`run ${runId} is a media run; continue it with image()`);
    expect(double.sent).toEqual([]);
  });

  it('refuses to continue an agent run with image()', async () => {
    const logDir = scratch();
    const { agent } = fakeSetup({
      attempts: [{ turns: [[{ type: 'turnEnd', text: 'x' }]] }],
      config: { eventLog: [eventLogDir(logDir)] },
    });
    const run = agent.run({ input: 'x', model: { harness: 'fake-a', id: 'fake-model' } });
    await collect(run);
    expect(() => agent.image({ runId: run.runId })).toThrow(
      `run ${run.runId} is an agent run; continue it with run()`,
    );
  });
});
