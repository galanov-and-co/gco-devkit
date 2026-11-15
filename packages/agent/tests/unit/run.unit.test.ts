import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
  mkdirSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';

import { resetBreaker } from '../../src/breaker.js';
import { errorSentence } from '../../src/errors.js';
import type { LogEvent, RunStreamEvent } from '../../src/events.js';
import { eventLogDir } from '../../src/log.server.js';
import { messageText } from '../../src/messages.js';
import { checkOutput } from '../../src/output.js';
import { fakeDeclaration } from '../../src/testing/harness.js';
import {
  answer,
  failsBeforeAck,
  oneShot,
  type FakeAttempt,
  type FakeStep,
} from '../../src/testing/script.js';
import { defineTool, sessionTools } from '../../src/tools/presets.js';
import {
  collect,
  exact,
  fakeSetup,
  final,
  reading,
  releaseAfterClose,
  stallAt,
  types,
  waitFor,
} from '../fake/agent.js';

const scratch = mkdtempSync(join(tmpdir(), 'agent-run-test-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));
afterEach(() => {
  resetBreaker();
  vi.useRealTimers();
});

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

const vendorTurn = (text: string): FakeStep[] => [
  { type: 'text', delta: text },
  { type: 'turnEnd', text, continues: true, cost: { usd: 0.01, source: 'estimated' } },
];

/** Two fakes on the `review` row: fake-a first (priority 0), fake-b next (priority 1). */
function twoCells(first: FakeAttempt[], second: FakeAttempt[], config = {}) {
  return fakeSetup({
    harnesses: [
      { declaration: fakeDeclaration({ id: 'fake-a' }), attempts: first },
      { declaration: fakeDeclaration({ id: 'fake-b' }), attempts: second },
    ],
    config,
  });
}

const ofType = <T extends RunStreamEvent['type']>(events: readonly RunStreamEvent[], type: T) =>
  events.filter((event): event is Extract<RunStreamEvent, { type: T }> => event.type === type);

describe('the one-shot stream (D8)', () => {
  it('is run.started, session.created, model.attempted ok, turn.started, text…, turn.finished, run.stopped done, done', async () => {
    const { agent, logged } = fakeSetup({
      attempts: [
        {
          sessionId: 'tx-1',
          turns: [
            [
              { type: 'text', delta: 'hel' },
              { type: 'text', delta: 'lo' },
              {
                type: 'turnEnd',
                text: 'hello',
                usage: { input: 3, cached: 1, output: 2 },
                cost: { usd: 0.5, source: 'estimated' },
              },
            ],
          ],
        },
      ],
    });
    const events = await collect(agent.run({ input: 'hi', model: exact() }));
    expect(types(events)).toEqual([
      'run.started',
      'session.created',
      'model.attempted',
      'turn.started',
      'text',
      'text',
      'turn.finished',
      'run.stopped',
      'done',
    ]);
    expect(events[0]).toMatchObject({
      type: 'run.started',
      continued: false,
      kind: 'agent',
      tooling: 'full',
    });
    expect(events[1]).toMatchObject({ type: 'session.created', sessionId: 'tx-1' });
    expect(events[2]).toMatchObject({ outcome: 'ok', harness: 'fake-a', model: 'fake-model' });
    expect(events[7]).toMatchObject({ type: 'run.stopped', outcome: 'done' });
    expect(final(events)).toEqual({
      type: 'done',
      text: 'hello',
      usage: { input: 3, cached: 1, output: 2 },
      cost: { usd: 0.5, source: 'estimated' },
    });
    expect(logged).toEqual(
      events.filter((event) => event.type !== 'text' && event.type !== 'done'),
    );
    for (const [i, event] of logged.entries())
      expect(event).toMatchObject({
        seq: i + 1,
        runId: events[0] && 'runId' in events[0] ? events[0].runId : '',
      });
  });

  it('makes exactly one start(spec, input) carrying the run input, with no turn() before it (D4)', async () => {
    const { agent, fake } = fakeSetup({ attempts: [oneShot('x')] });
    await collect(agent.run({ input: [{ type: 'text', text: 'parts' }], model: exact() }));
    expect(fake.calls.map((call) => call.type)).toEqual(['start', 'close']);
    expect(fake.callsOf('start')[0]).toMatchObject({ input: [{ type: 'text', text: 'parts' }] });
  });

  it('reports cost as unknown, never 0, when a turn has none (D17)', async () => {
    const { agent } = fakeSetup({ attempts: [{ turns: [[{ type: 'turnEnd', text: 'x' }]] }] });
    const events = await collect(agent.run({ input: 'x', model: exact() }));
    expect(final(events)).toMatchObject({ type: 'done', cost: { source: 'unknown' } });
    expect(final(events)).not.toHaveProperty('cost.usd');
  });
});

describe('run() refusals', () => {
  it('refuses a bad runId, an unknown tooling level, a media category and an unsupported output keyword', () => {
    const { agent } = fakeSetup({ attempts: [] });
    expect(() => agent.run({ input: 'x', model: exact(), runId: '../x' })).toThrow(
      "runId '../x' must match",
    );
    expect(() => agent.run({ input: 'x', model: exact(), runId: 'a'.repeat(129) })).toThrow(
      'must match',
    );
    expect(() => agent.run({ input: 'x', model: exact(), tooling: 'most' as never })).toThrow(
      "tooling must be one of none, builtin, full, not 'most'",
    );
    expect(() => agent.run({ input: 'x', model: 'image-high' })).toThrow(
      'image-high is a media category; use image()',
    );
    expect(() =>
      agent.run({ input: 'x', model: exact(), output: { type: 'string', nullable: true } }),
    ).toThrow('output: schema keyword nullable (at #) is not supported');
    expect(() => agent.run({ input: 'x', model: exact('fake-z') })).toThrow(
      "fake-z is not among this agent's harnesses: fake-a",
    );
  });

  it('refuses output on a harness without structured output, and a harness with no adapter', () => {
    const { agent } = fakeSetup({
      harnesses: [
        { declaration: fakeDeclaration({ id: 'fake-a', structuredOutput: false }), attempts: [] },
      ],
    });
    expect(() => agent.run({ input: 'x', model: exact(), output: { type: 'object' } })).toThrow(
      'fake-a does not support structured output',
    );
  });

  it("refuses a builtin level the harness does not offer at 'builtin' and 'full' (D10)", async () => {
    const declaration = fakeDeclaration({ id: 'fake-a', toolLevels: ['read'] });
    const { agent } = fakeSetup({
      harnesses: [{ declaration, attempts: [oneShot('x')] }],
      config: { tools: [{ kind: 'builtin', level: 'all' }] },
    });
    for (const tooling of ['builtin', 'full'] as const) {
      expect(() => agent.run({ input: 'x', model: exact(), tooling })).toThrow(
        "fake-a offers no 'all' built-in tools; it offers: read",
      );
    }
    const events = await collect(agent.run({ input: 'x', model: exact(), tooling: 'none' }));
    expect(final(events)).toMatchObject({ type: 'done' });
    const bare = fakeSetup({
      harnesses: [{ declaration: fakeDeclaration({ id: 'fake-a', toolLevels: [] }), attempts: [] }],
      config: { tools: [{ kind: 'builtin', level: 'read' }] },
    });
    expect(() => bare.agent.run({ input: 'x', model: exact() })).toThrow(
      "fake-a offers no 'read' built-in tools; it offers: none",
    );
  });

  it("refuses a harness declaring no workspace or MCP at 'full' (D9), thrown for the top session", () => {
    const declaration = fakeDeclaration({ id: 'fake-a', workspace: false, mcp: false });
    const message =
      "fake-a does not support workspace settings or mcp servers; start it at 'builtin'";
    const withWorkspace = fakeSetup({
      harnesses: [{ declaration, attempts: [oneShot('x')] }],
      config: { workspace: true },
    });
    expect(() => withWorkspace.agent.run({ input: 'x', model: exact() })).toThrow(message);
    const withMcp = fakeSetup({
      harnesses: [{ declaration, attempts: [oneShot('x')] }],
      config: { mcp: { s: { command: 'c' } } },
    });
    expect(() => withMcp.agent.run({ input: 'x', model: exact(), tooling: 'full' })).toThrow(
      message,
    );
    expect(() =>
      withMcp.agent.run({ input: 'x', model: exact(), tooling: 'builtin' }),
    ).not.toThrow();
  });
});

describe('runId (RFC §10)', () => {
  it('starts a run under a given id, or a generated one', async () => {
    const { agent } = fakeSetup({ attempts: [oneShot('a'), oneShot('b')] });
    const named = agent.run({ input: 'x', model: exact(), runId: 'my.run_1-a' });
    expect(named.runId).toBe('my.run_1-a');
    const events = await collect(named);
    expect(events[0]).toMatchObject({ runId: 'my.run_1-a' });
    const generated = agent.run({ input: 'x', model: exact() });
    expect(generated.runId).toMatch(/^[0-9a-f-]{36}$/);
    await collect(generated);
  });

  it('refuses to continue a log under eventLogDir with no run.started (RFC §13)', () => {
    const dir = join(scratch, 'existing');
    mkdirSync(join(dir, 'r-old'), { recursive: true });
    writeFileSync(join(dir, 'r-old', 'events.jsonl'), '');
    const { agent } = fakeSetup({ attempts: [], config: { eventLog: [eventLogDir(dir)] } });
    expect(() => agent.run({ input: 'x', model: exact(), runId: 'r-old' })).toThrow(
      'run r-old has a log with no run.started to continue',
    );
  });

  it('writes the log to <dir>/<runId>/events.jsonl when the agent has eventLogDir', async () => {
    const dir = join(scratch, 'logs');
    const { agent, fake } = fakeSetup({
      attempts: [oneShot('x')],
      config: { eventLog: [eventLogDir(dir)] },
    });
    const events = await collect(agent.run({ input: 'x', model: exact(), runId: 'r-log' }));
    const lines = readFileSync(join(dir, 'r-log', 'events.jsonl'), 'utf8')
      .trimEnd()
      .split('\n');
    expect(lines.map((line) => JSON.parse(line) as unknown)).toEqual(
      events.filter((e) => e.type !== 'text' && e.type !== 'done'),
    );
    expect(fake.callsOf('start')[0]).toMatchObject({ spec: { keepTranscript: true } });
  });

  it('tells the harness factory the run id and the agent’s log directory', async () => {
    const dir = join(scratch, 'context-logs');
    const { agent, fake } = fakeSetup({
      attempts: [oneShot('x')],
      config: { eventLog: [eventLogDir(dir)] },
    });
    await collect(agent.run({ input: 'x', model: exact(), runId: 'r-context' }));
    expect(fake.contexts).toEqual([{ runId: 'r-context', logDir: dir }]);
  });

  it('names no log directory to the factory of an agent without one', async () => {
    const { agent, fake } = fakeSetup({ attempts: [oneShot('x')] });
    await collect(agent.run({ input: 'x', model: exact(), runId: 'r-plain' }));
    expect(fake.contexts).toEqual([{ runId: 'r-plain' }]);
    expect(fake.contexts[0]).not.toHaveProperty('logDir');
  });
});

describe('the run folder (D16)', () => {
  it('leaves no folder for a text-only run and writes file parts to <root>/agent/<runId>/', async () => {
    const root = join(scratch, 'folders');
    const { agent, fake } = fakeSetup({
      attempts: [oneShot('a'), oneShot('b')],
      internals: { tmpRoot: root },
    });
    await collect(agent.run({ input: 'text only', model: exact(), runId: 'r-text' }));
    expect(existsSync(join(root, 'agent', 'r-text'))).toBe(false);
    const data = new TextEncoder().encode('file body');
    await collect(
      agent.run({
        input: [
          { type: 'text', text: 'see the file' },
          { type: 'file', name: '../notes.txt', data },
        ],
        model: exact(),
        runId: 'r-file',
      }),
    );
    const folder = join(root, 'agent', 'r-file');
    expect(readdirSync(folder)).toEqual(['1-notes.txt']);
    expect(readFileSync(join(folder, '1-notes.txt'), 'utf8')).toBe('file body');
    expect(fake.callsOf('start')[1]).toMatchObject({
      input: [
        { type: 'text' },
        { type: 'file', name: '../notes.txt', path: join(folder, '1-notes.txt') },
      ],
    });
  });
});

describe('output (D12)', () => {
  const askShape = {
    type: 'object',
    properties: {
      answer: { type: 'string' },
      sources: {
        type: 'array',
        items: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
      },
    },
    required: ['answer', 'sources'],
    additionalProperties: false,
  };
  const storyShape = {
    type: 'object',
    properties: {
      title: { type: 'string', minLength: 1 },
      pages: {
        type: 'array',
        minItems: 1,
        items: {
          type: 'object',
          properties: { text: { type: 'string' }, illustration: { type: 'string' } },
          required: ['text', 'illustration'],
        },
      },
    },
    required: ['title', 'pages'],
  };
  const contractShape = {
    type: 'object',
    properties: { word: { type: 'string', enum: ['yes', 'no'] } },
    required: ['word'],
  };

  it('checks a corpus valid and invalid', () => {
    expect(
      checkOutput(askShape, { text: '', output: { answer: 'a', sources: [{ path: 'p' }] } }).ok,
    ).toBe(true);
    expect(checkOutput(askShape, { text: '', output: { answer: 'a', sources: [{}] } }).ok).toBe(
      false,
    );
    expect(
      checkOutput(askShape, { text: '', output: { answer: 'a', sources: [], extra: 1 } }).ok,
    ).toBe(false);
    expect(
      checkOutput(storyShape, {
        text: JSON.stringify({ title: 'T', pages: [{ text: 'a', illustration: 'b' }] }),
      }).ok,
    ).toBe(true);
    expect(checkOutput(storyShape, { text: JSON.stringify({ title: '', pages: [] }) }).ok).toBe(
      false,
    );
    expect(checkOutput(contractShape, { text: '{"word":"yes"}' }).ok).toBe(true);
    expect(checkOutput(contractShape, { text: '{"word":"maybe"}' })).toMatchObject({
      ok: false,
      message: expect.stringContaining('/word') as unknown,
    });
    expect(checkOutput(contractShape, { text: 'not json' })).toEqual({
      ok: false,
      message: 'output: the final answer is not JSON',
    });
  });

  it('a valid last result ends done with the output', async () => {
    const { agent, fake } = fakeSetup({ attempts: [{ turns: [answer('{"word":"no"}')] }] });
    const events = await collect(agent.run({ input: 'x', model: exact(), output: contractShape }));
    expect(final(events)).toMatchObject({ type: 'done', output: { word: 'no' } });
    expect(fake.callsOf('start')[0]).toMatchObject({ spec: { output: contractShape } });
  });

  it('a last result failing the schema ends invalid_output through the routine, before the timers advance', async () => {
    vi.useFakeTimers();
    const { agent } = fakeSetup({
      attempts: [{ turns: [answer('x', { output: { word: 'maybe' } })] }],
    });
    const events = await collect(agent.run({ input: 'x', model: exact(), output: contractShape }));
    const stopped = ofType(events, 'run.stopped');
    expect(stopped).toHaveLength(1);
    expect(stopped[0]).toMatchObject({ outcome: 'error', error: { kind: 'invalid_output' } });
    expect(final(events)).toMatchObject({ type: 'error', kind: 'invalid_output' });
  });
});

describe('the top session ending in error (D4, D27)', () => {
  it('a limit after output logs run.stopped error and yields error limit before the timers advance', async () => {
    vi.useFakeTimers();
    const { agent, fake } = fakeSetup({
      attempts: [
        {
          turns: [
            [
              { type: 'text', delta: 'partial' },
              { type: 'error', kind: 'limit', message: 'spent' },
            ],
          ],
        },
      ],
    });
    const events = await collect(agent.run({ input: 'x', model: exact() }));
    expect(ofType(events, 'run.stopped')).toEqual([
      expect.objectContaining({ outcome: 'error', error: { kind: 'limit', message: 'spent' } }),
    ]);
    expect(ofType(events, 'turn.finished')[0]).toMatchObject({
      outcome: 'error',
      error: { kind: 'limit' },
    });
    expect(final(events)).toMatchObject({ type: 'error', kind: 'limit', message: 'spent' });
    expect(fake.callsOf('close')).toHaveLength(1);
  });
});

describe('the step cap (D27)', () => {
  it('run.started holds maxSteps 200 by default and no key for Infinity, whose 201-step script ends done', async () => {
    const byDefault = fakeSetup({ attempts: [oneShot('x')] });
    const events = await collect(byDefault.agent.run({ input: 'x', model: exact() }));
    expect(events[0]).toMatchObject({ type: 'run.started', maxSteps: 200 });
    const steps = Array.from({ length: 200 }, (_, i) => vendorTurn(`t${i}`)).flat();
    const unlimited = fakeSetup({
      attempts: [{ turns: [[...steps, ...answer('last')]] }],
      config: { maxSteps: Infinity },
    });
    const long = await collect(unlimited.agent.run({ input: 'x', model: exact() }));
    expect(long[0]).not.toHaveProperty('maxSteps');
    expect(ofType(long, 'turn.started')).toHaveLength(201);
    expect(final(long)).toMatchObject({ type: 'done', text: 'last' });
  });

  it('gives back the steps of an attempt that fails before output: maxSteps 1 falls back and ends done', async () => {
    const { agent } = twoCells([failsBeforeAck('transient')], [oneShot('second')], {
      maxSteps: 1,
    });
    const events = await collect(agent.run({ input: 'x', model: 'review' }));
    expect(ofType(events, 'model.attempted').map((e) => [e.harness, e.outcome])).toEqual([
      ['fake-a', 'error'],
      ['fake-b', 'ok'],
    ]);
    expect(final(events)).toMatchObject({ type: 'done', text: 'second' });
  });

  it('counts a vendor turn at the turnEnd{continues:true} that reports it, logged turn.started{vendor:true}', async () => {
    const { agent } = fakeSetup({
      attempts: [{ turns: [[...vendorTurn('one'), ...answer('two', { coverage: 'count' })]] }],
      config: { maxSteps: 2 },
    });
    const events = await collect(agent.run({ input: 'x', model: exact() }));
    expect(types(events).filter((t) => t.startsWith('turn.'))).toEqual([
      'turn.started',
      'turn.finished',
      'turn.started',
      'turn.finished',
    ]);
    const started = ofType(events, 'turn.started');
    expect(started[0]).not.toHaveProperty('vendor');
    expect(started[1]).toMatchObject({ vendor: true });
    const finished = ofType(events, 'turn.finished');
    expect(finished[0]).not.toHaveProperty('coverage');
    expect(finished[1]).toMatchObject({ coverage: 'count', outcome: 'done' });
    expect(final(events)).toMatchObject({
      type: 'done',
      text: 'two',
      cost: { usd: 0.02, source: 'estimated' },
    });
  });

  it('interrupts a vendor turn past the cap: turn.finished aborted, run.stopped error max_steps, error max_steps', async () => {
    const { agent, fake, timeline } = fakeSetup({
      attempts: [
        { turns: [[...vendorTurn('one'), { type: 'delay', ms: 50 }, ...answer('never')]] },
      ],
      config: { maxSteps: 1 },
    });
    const run = agent.run({ input: 'x', model: exact(), runId: 'r1' });
    const events = await collect(run);
    const message =
      'run r1 stopped at maxSteps (1): raise createAgent({ maxSteps }) and continue the run';
    expect(ofType(events, 'turn.finished').map((e) => e.outcome)).toEqual(['done', 'aborted']);
    expect(ofType(events, 'run.stopped')).toEqual([
      expect.objectContaining({ outcome: 'error', error: { kind: 'max_steps', message } }),
    ]);
    expect(final(events)).toMatchObject({ type: 'error', kind: 'max_steps', message });
    expect(fake.callsOf('interrupt')).toHaveLength(1);
    expect(timeline.indexOf('fake-a:interrupt#0')).toBeLessThan(timeline.indexOf('run.stopped'));
  });

  it('names maxSteps 200 in the default message', async () => {
    const steps = Array.from({ length: 200 }, (_, i) => vendorTurn(`t${i}`)).flat();
    const { agent } = fakeSetup({
      attempts: [{ turns: [[...steps, { type: 'delay', ms: 50 }, ...answer('x')]] }],
    });
    const events = await collect(agent.run({ input: 'x', model: exact(), runId: 'r1' }));
    expect(final(events)).toMatchObject({
      type: 'error',
      kind: 'max_steps',
      message:
        'run r1 stopped at maxSteps (200): raise createAgent({ maxSteps }) and continue the run',
    });
  });

  it('kills a vendor turn that never confirms the interrupt at 30 s, then logs it aborted, then run.stopped', async () => {
    vi.useFakeTimers();
    const { agent, fake, timeline } = fakeSetup({
      attempts: [
        {
          turns: [[...vendorTurn('one'), { type: 'delay', ms: 60_000 }]],
          interrupts: [{ confirmMs: 'never' }],
        },
      ],
      config: { maxSteps: 1 },
    });
    const events: RunStreamEvent[] = [];
    const reading = (async () => {
      for await (const event of agent.run({ input: 'x', model: exact(), runId: 'r1' }))
        events.push(event);
    })();
    await vi.advanceTimersByTimeAsync(29_999);
    expect(fake.callsOf('kill')).toHaveLength(0);
    expect(types(events)).not.toContain('run.stopped');
    await vi.advanceTimersByTimeAsync(1);
    await reading;
    expect(fake.callsOf('kill')).toHaveLength(1);
    const kill = timeline.indexOf('fake-a:kill#0');
    const aborted = timeline.lastIndexOf('turn.finished');
    expect(kill).toBeGreaterThan(-1);
    expect(aborted).toBeGreaterThan(kill);
    expect(timeline.indexOf('run.stopped')).toBeGreaterThan(aborted);
    expect(ofType(events, 'turn.finished').at(-1)).toMatchObject({ outcome: 'aborted' });
    expect(final(events)).toMatchObject({ type: 'error', kind: 'max_steps' });
  });

  it('interrupts every turn that starts during the wait; exactly one run.stopped', async () => {
    const { agent, fake } = fakeSetup({
      attempts: [
        {
          turns: [[...vendorTurn('one'), { type: 'delay', ms: 50 }, ...answer('never')]],
          interrupts: [
            { steps: [{ type: 'turnEnd', text: 'queued', continues: true }], confirmMs: 'never' },
            { confirmMs: 0 },
          ],
        },
      ],
      config: { maxSteps: 1 },
    });
    const events = await collect(agent.run({ input: 'x', model: exact() }));
    expect(fake.callsOf('interrupt')).toHaveLength(2);
    expect(ofType(events, 'turn.finished').map((e) => e.outcome)).toEqual([
      'done',
      'aborted',
      'aborted',
    ]);
    expect(ofType(events, 'turn.started').map((e) => e.vendor === true)).toEqual([
      false,
      true,
      true,
    ]);
    expect(ofType(events, 'run.stopped')).toHaveLength(1);
    expect(final(events)).toMatchObject({ kind: 'max_steps' });
  });
});

describe('an adapter that skips acknowledged (D29 S1)', () => {
  it('fails output with no acknowledged before it as unknown, logs no session.created, and moves on to no cell', async () => {
    const { agent, fakes, logged } = twoCells(
      [{ ...oneShot('a'), skipsAcknowledged: true }],
      [oneShot('b')],
    );
    const events = await collect(agent.run({ input: 'x', model: 'review' }));
    expect(final(events)).toMatchObject({
      type: 'error',
      kind: 'unknown',
      message:
        'fake-a sent text before acknowledged, which the harness contract requires first (D29 S1)',
    });
    expect(logged.some((event) => event.type === 'session.created')).toBe(false);
    expect(ofType(events, 'text')).toHaveLength(0);
    expect(fakes[0]?.callsOf('start')).toHaveLength(1);
    expect(fakes[0]?.callsOf('close')).toHaveLength(1);
    expect(fakes[1]?.callsOf('start')).toHaveLength(0);
  });
});

describe('close() once per session (D20)', () => {
  const closesAfterStopped = (timeline: string[], count: number) => {
    const stopped = timeline.indexOf('run.stopped');
    const closes = timeline.flatMap((entry, i) => (entry.includes(':close#') ? [i] : []));
    expect(closes).toHaveLength(count);
    for (const i of closes) expect(i).toBeGreaterThan(stopped);
  };

  it('closes once after run.stopped for a run ending done, in error after output, and at the step cap', async () => {
    const done = fakeSetup({ attempts: [oneShot('x')] });
    await collect(done.agent.run({ input: 'x', model: exact() }));
    closesAfterStopped(done.timeline, 1);
    const error = fakeSetup({
      attempts: [
        {
          turns: [
            [
              { type: 'text', delta: 'x' },
              { type: 'error', kind: 'invalid' },
            ],
          ],
        },
      ],
    });
    await collect(error.agent.run({ input: 'x', model: exact() }));
    closesAfterStopped(error.timeline, 1);
    const cap = fakeSetup({
      attempts: [{ turns: [[...vendorTurn('a'), { type: 'delay', ms: 50 }]] }],
      config: { maxSteps: 1 },
    });
    await collect(cap.agent.run({ input: 'x', model: exact() }));
    closesAfterStopped(cap.timeline, 1);
  });

  it('closes a failed attempt when it ends, before the next start, once', async () => {
    const { agent, fakes, timeline } = twoCells([failsBeforeAck('transient')], [oneShot('ok')]);
    const events = await collect(agent.run({ input: 'x', model: 'review' }));
    expect(final(events)).toMatchObject({ type: 'done' });
    expect(fakes[0]?.callsOf('close')).toHaveLength(1);
    expect(fakes[1]?.callsOf('close')).toHaveLength(1);
    const calls = timeline.filter((entry) => entry.startsWith('fake-'));
    expect(calls).toEqual([
      'fake-a:start#0',
      'fake-a:close#0',
      'fake-b:start#0',
      'fake-b:close#0',
      // Each harness's end() once, after every close() (D16, D29).
      'fake-a:end',
      'fake-b:end',
    ]);
    expect(timeline.indexOf('fake-b:close#0')).toBeGreaterThan(timeline.indexOf('run.stopped'));
  });

  it('yields done only after a late close() has resolved', async () => {
    const { agent } = fakeSetup({ attempts: [{ ...oneShot('x'), close: { delayMs: 80 } }] });
    let closed = false;
    setTimeout(() => {
      closed = true;
    }, 60);
    const events = await collect(agent.run({ input: 'x', model: exact() }));
    expect(closed).toBe(true);
    expect(final(events)).toMatchObject({ type: 'done' });
  });

  it('logs a rejecting close() as session.closeFailed and still ends done', async () => {
    const { agent } = fakeSetup({
      attempts: [{ ...oneShot('x'), close: { reject: 'flush failed' } }],
    });
    const events = await collect(agent.run({ input: 'x', model: exact() }));
    expect(types(events).slice(-3)).toEqual(['run.stopped', 'session.closeFailed', 'done']);
    expect(ofType(events, 'session.closeFailed')[0]).toMatchObject({
      sessionId: ofType(events, 'session.created')[0]!.sessionId,
      error: 'flush failed',
    });
    expect(ofType(events, 'run.stopped')[0]).toMatchObject({ outcome: 'done' });
  });

  it('starts the next cell before a late rejecting close() of the failed attempt settles; done after closeFailed', async () => {
    const { agent, timeline } = twoCells(
      [{ ...failsBeforeAck('limit'), close: { delayMs: 50, reject: 'late failure' } }],
      [{ ...oneShot('ok'), close: { delayMs: 10 } }],
    );
    const events = await collect(agent.run({ input: 'x', model: 'review' }));
    expect(timeline.indexOf('fake-a:close#0')).toBeLessThan(timeline.indexOf('fake-b:start#0'));
    expect(timeline.indexOf('fake-b:start#0')).toBeLessThan(
      timeline.indexOf('session.closeFailed'),
    );
    const order = types(events);
    expect(order.indexOf('session.closeFailed')).toBeLessThan(order.indexOf('done'));
    expect(final(events)).toMatchObject({ type: 'done' });
  });

  it('refuses run({ runId }) after run.stopped while a late close() is pending', async () => {
    const { agent } = fakeSetup({
      attempts: [{ ...oneShot('x'), close: { delayMs: 80 } }, oneShot('again')],
    });
    const run = agent.run({ input: 'x', model: exact(), runId: 'r-late' });
    const seen: string[] = [];
    for await (const event of run) {
      seen.push(event.type);
      if (event.type === 'run.stopped') {
        expect(() => agent.run({ input: 'x', model: exact(), runId: 'r-late' })).toThrow(
          'run r-late is in progress',
        );
      }
    }
    expect(seen.at(-1)).toBe('done');
    await collect(agent.run({ input: 'x', model: exact(), runId: 'r-late' }));
  });

  it('does not hold the id for a host that stopped iterating after run.stopped', async () => {
    const { agent } = fakeSetup({
      attempts: [{ ...oneShot('x'), close: { delayMs: 80 } }, oneShot('again')],
    });
    const iterator = agent
      .run({ input: 'x', model: exact(), runId: 'r-gone' })
      [Symbol.asyncIterator]();
    for (let r = await iterator.next(); !r.done; r = await iterator.next()) {
      if (r.value.type === 'run.stopped') break;
    }
    // No more next() and no return(): the host is gone.
    expect(() => agent.run({ input: 'x', model: exact(), runId: 'r-gone' })).toThrow(
      'run r-gone is in progress',
    );
    await sleep(150);
    const again = await collect(agent.run({ input: 'x', model: exact(), runId: 'r-gone' }));
    expect(final(again)).toMatchObject({ type: 'done', text: 'again' });
  });

  it('closes a session whose start failed inside it, once, and starts the next cell', async () => {
    const { agent, fakes } = twoCells(
      [{ startError: { kind: 'transient', message: 'abort rejected' }, turns: [] }],
      [oneShot('ok')],
    );
    const events = await collect(agent.run({ input: 'x', model: 'review' }));
    expect(ofType(events, 'model.attempted')[0]).toMatchObject({
      harness: 'fake-a',
      outcome: 'error',
      error: { kind: 'transient', message: 'abort rejected' },
    });
    expect(fakes[0]?.callsOf('start')).toHaveLength(1);
    expect(fakes[0]?.callsOf('close')).toHaveLength(1);
    expect(final(events)).toMatchObject({ type: 'done', text: 'ok' });
  });
});

describe('our tools around a turn (D7, D13)', () => {
  it('logs tool.calling before the handler and tool.called after, coercing the arguments', async () => {
    const seen: unknown[] = [];
    const tool = defineTool({
      name: 'lookup',
      description: 'looks up',
      input: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
      handler: (args) => {
        seen.push(args);
        return { found: true };
      },
      maxResultTokens: 10,
    });
    const { agent, fake, timeline } = fakeSetup({
      attempts: [
        {
          turns: [
            [
              { type: 'toolCall', name: 'lookup', args: { id: 1 } },
              { type: 'toolCall', name: 'lookup', args: {} },
              { type: 'toolCall', name: 'missing', args: {} },
              ...answer('done'),
            ],
          ],
        },
      ],
      config: { tools: [tool] },
    });
    const events = await collect(agent.run({ input: 'x', model: exact() }));
    expect(seen).toEqual([{ id: '1' }]);
    expect(fake.toolResults.map((r) => r.result)).toEqual([
      { ok: true, text: '{"found":true}' },
      { ok: false, text: expect.stringContaining('invalid arguments') as unknown },
      { ok: false, text: "unknown tool 'missing'" },
    ]);
    expect(ofType(events, 'tool.calling')).toHaveLength(3);
    expect(ofType(events, 'tool.called').map((e) => e.ok)).toEqual([true, false, false]);
    expect(timeline.indexOf('tool.calling')).toBeLessThan(timeline.indexOf('tool.called'));
    expect(fake.callsOf('start')[0]).toMatchObject({
      spec: { tools: { specs: [{ name: 'lookup', maxResultChars: 40 }] } },
    });
  });

  it('returns a throwing handler as a tool error', async () => {
    const tool = defineTool({
      name: 'boom',
      description: 'throws',
      input: { type: 'object' },
      handler: () => {
        throw new Error('handler broke');
      },
    });
    const text = defineTool({
      name: 'plain',
      description: 'text',
      input: { type: 'object' },
      handler: () => 'plain text',
    });
    const { agent, fake } = fakeSetup({
      attempts: [
        {
          turns: [
            [
              { type: 'toolCall', name: 'boom', args: {} },
              { type: 'toolCall', name: 'plain', args: {} },
              ...answer('done'),
            ],
          ],
        },
      ],
      config: { tools: [tool, text] },
    });
    await collect(agent.run({ input: 'x', model: exact() }));
    expect(fake.toolResults.map((r) => r.result)).toEqual([
      { ok: false, text: 'handler broke' },
      { ok: true, text: 'plain text' },
    ]);
  });

  it('passes tooling as the spec: builtin, mcp and workspace only at full', async () => {
    const { agent, fake } = fakeSetup({
      attempts: [oneShot('a'), oneShot('b'), oneShot('c')],
      config: {
        tools: [{ kind: 'builtin', level: 'read' }],
        workspace: true,
        mcp: { s: { command: 'c' } },
      },
    });
    await collect(agent.run({ input: 'x', model: exact() }));
    await collect(agent.run({ input: 'x', model: exact(), tooling: 'builtin' }));
    await collect(agent.run({ input: 'x', model: exact(), tooling: 'none' }));
    const specs = fake
      .callsOf('start')
      .map((call) => (call.type === 'start' ? call.spec : undefined));
    expect(
      specs.map((s) => [s?.tooling, s?.builtin, s?.workspace, Object.keys(s?.mcp ?? {})]),
    ).toEqual([
      ['full', 'read', true, ['s']],
      ['builtin', 'read', false, []],
      ['none', null, false, []],
    ]);
  });
});

describe('the quiet rule (D4, D27)', () => {
  const create = (...sessions: Record<string, unknown>[]): FakeStep => ({
    type: 'toolCall',
    name: 'session_create',
    args: { sessions },
  });
  const message = (to: () => string, text: string): FakeStep => ({
    type: 'toolCall',
    name: 'session_message',
    args: () => ({ messages: [{ session_id: to(), text }] }),
  });
  const ids = (logged: readonly LogEvent[]): string[] =>
    ofType(logged, 'session.created').map((event) => event.sessionId);
  const ofSession = (logged: readonly LogEvent[], sessionId: string | undefined) =>
    logged.filter((e) => 'sessionId' in e && e.sessionId === sessionId);

  it('a child in flight keeps the run open after the top session’s turn ends, until its report is delivered and answered', async () => {
    const { agent, fake, logged, timeline } = fakeSetup({
      attempts: [
        {
          turns: [
            [create({ prompt: 'child', model: 'review' }), ...answer('top one')],
            answer('top two'),
          ],
        },
        // Acknowledged, so session_create returns (D29 S12), then held mid-turn.
        { turns: [[{ type: 'acknowledged' }, { type: 'hold' }, ...answer('child')]] },
      ],
      config: { tools: [sessionTools] },
    });
    const reader = reading(agent.run({ input: 'x', model: exact() }));
    await waitFor(() => ofType(logged, 'turn.finished').length === 1, 'the top turn’s end');
    for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve));
    expect(ofType(logged, 'run.stopped')).toHaveLength(0);
    expect(ofType(logged, 'turn.started')).toHaveLength(2);
    fake.release(1);
    await reader.done;
    expect(final(reader.events)).toMatchObject({ type: 'done', text: 'top two' });
    const delivered = timeline.indexOf('message.delivered');
    expect(delivered).toBeGreaterThan(-1);
    expect(timeline.lastIndexOf('turn.finished')).toBeGreaterThan(delivered);
    expect(timeline.indexOf('run.stopped')).toBeGreaterThan(timeline.lastIndexOf('turn.finished'));
  });

  it('a vendor-queued turn keeps the run open until its end; a child’s two such turns both reach its creator', async () => {
    const { agent, logged, timeline } = fakeSetup({
      attempts: [
        {
          turns: [
            [create({ prompt: 'child', model: 'review' }), ...answer('top one')],
            answer('top two'),
            answer('top three'),
          ],
        },
        {
          turns: [
            [
              ...vendorTurn('first'),
              { type: 'delay', ms: 20 },
              { type: 'turnEnd', text: 'second' },
            ],
          ],
        },
      ],
      config: { tools: [sessionTools] },
    });
    const events = await collect(agent.run({ input: 'x', model: exact() }));
    expect(final(events)).toMatchObject({ type: 'done' });
    const [top, child] = ids(logged);
    expect(
      ofType(logged, 'message.sent')
        .filter((m) => m.from === child && m.to === top)
        .map((m) => m.text),
    ).toEqual(['first', 'second']);
    const childTurns = ofSession(logged, child).filter((e) => e.type === 'turn.started');
    expect(childTurns[1]).toMatchObject({ vendor: true });
    const secondEnd = logged.findIndex(
      (e) =>
        e.type === 'turn.finished' && e.turnId === (childTurns[1] as { turnId: string }).turnId,
    );
    expect(logged.findIndex((e) => e.type === 'run.stopped')).toBeGreaterThan(secondEnd);
    expect(timeline.filter((t) => t === 'run.stopped')).toHaveLength(1);
  });

  /** The top session ends in error after output while a child is mid-turn. */
  function topErrorWithChild(child: FakeAttempt) {
    return fakeSetup({
      attempts: [
        {
          turns: [
            [
              create({ prompt: 'child', model: 'review' }),
              { type: 'delay', ms: 5 },
              { type: 'error', kind: 'refusal', message: 'no' },
            ],
          ],
        },
        child,
      ],
      config: { tools: [sessionTools] },
    });
  }

  it('the top session’s error stops a child that confirms in 10 ms: interrupt, no kill, aborted, one run.stopped error', async () => {
    vi.useFakeTimers();
    const { agent, fake, logged, timeline } = topErrorWithChild({
      turns: [[{ type: 'builtinToolCall' }, { type: 'hold' }]],
      interrupts: [{ confirmMs: 10 }],
    });
    const reader = reading(agent.run({ input: 'x', model: exact() }));
    await vi.advanceTimersByTimeAsync(5);
    expect(fake.callsOf('interrupt')).toEqual([{ type: 'interrupt', session: 1 }]);
    await vi.advanceTimersByTimeAsync(10);
    await reader.done;
    expect(fake.callsOf('kill')).toHaveLength(0);
    const child = ids(logged)[1];
    const finished = ofSession(logged, child).filter((e) => e.type === 'turn.finished');
    expect(finished).toEqual([expect.objectContaining({ outcome: 'aborted' })]);
    expect(timeline.indexOf('run.stopped')).toBeGreaterThan(timeline.lastIndexOf('turn.finished'));
    expect(ofType(logged, 'run.stopped')).toEqual([
      expect.objectContaining({ outcome: 'error', error: { kind: 'refusal', message: 'no' } }),
    ]);
    expect(final(reader.events)).toMatchObject({ type: 'error', kind: 'refusal' });
  });

  it('the top session’s error stops a child that never confirms: interrupt at the error, kill at 30 s and not before', async () => {
    vi.useFakeTimers();
    const { agent, fake, logged, timeline } = topErrorWithChild({
      turns: [[{ type: 'builtinToolCall' }, { type: 'hold' }]],
      interrupts: [{ confirmMs: 'never' }],
    });
    const reader = reading(agent.run({ input: 'x', model: exact() }));
    await vi.advanceTimersByTimeAsync(5);
    expect(fake.callsOf('interrupt')).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(29_999);
    expect(fake.callsOf('kill')).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    await reader.done;
    expect(fake.callsOf('kill')).toEqual([{ type: 'kill', session: 1 }]);
    const kill = timeline.indexOf('fake-a:kill#1');
    const aborted = logged.findIndex(
      (e) => e.type === 'turn.finished' && e.sessionId === ids(logged)[1],
    );
    expect(logged[aborted]).toMatchObject({ outcome: 'aborted' });
    expect(timeline.indexOf('fake-a:interrupt#1')).toBeLessThan(kill);
    expect(timeline.lastIndexOf('turn.finished')).toBeGreaterThan(kill);
    expect(timeline.indexOf('run.stopped')).toBeGreaterThan(timeline.lastIndexOf('turn.finished'));
    expect(ofType(logged, 'run.stopped')).toEqual([expect.objectContaining({ outcome: 'error' })]);
  });

  it('starts nothing once the routine is entered: tool calls during the wait return "run is stopping" (the stopped flag)', async () => {
    vi.useFakeTimers();
    const { agent, fake, logged } = fakeSetup({
      attempts: [
        {
          turns: [
            [
              create({ prompt: 'a', model: 'review' }, { prompt: 'b', model: 'review' }),
              { type: 'delay', ms: 20 },
              message(() => ids(logged)[1]!, 'for a'),
              { type: 'delay', ms: 5 },
              { type: 'error', kind: 'refusal', message: 'no' },
            ],
          ],
        },
        {
          messages: [{ accepted: false }],
          turns: [[{ type: 'builtinToolCall' }, { type: 'hold' }]],
          interrupts: [
            {
              confirmMs: 'never',
              steps: [
                message(() => ids(logged)[2]!, 'for b'),
                create({ prompt: 'late', model: 'review' }),
              ],
            },
          ],
        },
        oneShot('b done'),
        oneShot('never'),
      ],
      config: { tools: [sessionTools] },
    });
    const reader = reading(agent.run({ input: 'x', model: exact() }));
    await vi.advanceTimersByTimeAsync(25);
    const [top, a, b] = ids(logged);
    const topEnd = logged.findIndex((e) => e.type === 'turn.finished' && e.sessionId === top);
    expect(topEnd).toBeGreaterThan(-1);
    await vi.advanceTimersByTimeAsync(30_000);
    await vi.advanceTimersByTimeAsync(30_000);
    await reader.done;
    // A's tool calls during the wait were refused, and nothing they asked for was logged.
    expect(fake.toolResults.filter((r) => r.session === 1).map((r) => r.result)).toEqual([
      { ok: false, text: 'run is stopping' },
      { ok: false, text: 'run is stopping' },
    ]);
    const after = logged.slice(topEnd + 1);
    expect(after.filter((e) => e.type === 'turn.started')).toHaveLength(0);
    expect(after.filter((e) => e.type === 'session.created')).toHaveLength(0);
    expect(after.filter((e) => e.type === 'message.sent' && e.to === b)).toHaveLength(0);
    // No turn() or start for B after its first turn, none for A after its aborted end, and no new session.
    expect(fake.callsOf('start')).toHaveLength(3);
    expect(fake.callsOf('turn')).toHaveLength(0);
    expect(ofSession(logged, a).filter((e) => e.type === 'turn.finished')).toEqual([
      expect.objectContaining({ outcome: 'aborted' }),
    ]);
    expect(ofType(logged, 'run.stopped')).toEqual([expect.objectContaining({ outcome: 'error' })]);
    expect(final(reader.events)).toMatchObject({ type: 'error', kind: 'refusal' });
  });

  it('a report to a creator that ended in error stays undelivered, wakes no one, and the run still reaches quiet', async () => {
    const { agent, fake, logged } = fakeSetup({
      attempts: [
        {
          turns: [
            [create({ prompt: 'child', model: 'review' }), ...answer('top one')],
            answer('top two'),
          ],
        },
        {
          turns: [
            [
              create({ prompt: 'grandchild', model: 'review' }),
              { type: 'error', kind: 'invalid', message: 'child broke' },
            ],
          ],
        },
        {
          turns: [
            [{ type: 'acknowledged' }, { type: 'delay', ms: 20 }, ...answer('grandchild report')],
          ],
        },
      ],
      config: { tools: [sessionTools] },
    });
    const events = await collect(agent.run({ input: 'x', model: exact() }));
    expect(final(events)).toMatchObject({ type: 'done', text: 'top two' });
    const report = ofType(logged, 'message.sent').find((m) => m.text === 'grandchild report')!;
    expect(report).toBeDefined();
    expect(ofType(logged, 'message.delivered').map((d) => d.messageId)).not.toContain(
      report.messageId,
    );
    expect(fake.calls.filter((c) => c.session === 1).map((c) => c.type)).toEqual([
      'start',
      'close',
    ]);
  });

  it('a message queued for a child whose turn then ends in error after output gets no turn() and no delivery; the run ends done', async () => {
    const { agent, fake, logged } = fakeSetup({
      attempts: [
        {
          turns: [
            [
              create({ prompt: 'child', model: 'review' }),
              message(() => ids(logged)[1]!, 'later'),
              ...answer('top one'),
            ],
            answer('top two'),
          ],
        },
        {
          messages: [{ accepted: false }],
          turns: [
            [
              { type: 'builtinToolCall' },
              { type: 'delay', ms: 20 },
              { type: 'error', kind: 'invalid', message: 'mid-turn' },
            ],
          ],
        },
      ],
      config: { tools: [sessionTools] },
    });
    const events = await collect(agent.run({ input: 'x', model: exact() }));
    expect(final(events)).toMatchObject({ type: 'done', text: 'top two' });
    expect(fake.calls.filter((c) => c.session === 1 && c.type === 'turn')).toHaveLength(0);
    const later = ofType(logged, 'message.sent').find((m) => m.text === 'later')!;
    expect(ofType(logged, 'message.delivered').map((d) => d.messageId)).not.toContain(
      later.messageId,
    );
    const child = ids(logged)[1]!;
    expect(fake.callsOf('turn')).toEqual([
      {
        type: 'turn',
        session: 0,
        input: messageText(child, errorSentence(child, { kind: 'invalid', message: 'mid-turn' })),
      },
    ]);
  });

  const word = {
    type: 'object',
    properties: { word: { type: 'string', enum: ['yes', 'no'] } },
    required: ['word'],
  };

  /** The top session's interim result while a child runs, then its last result after the child's report. */
  function interimThenLast(interim: unknown, last: unknown) {
    return fakeSetup({
      attempts: [
        {
          turns: [
            [
              create({ prompt: 'child', model: 'review' }),
              ...answer('interim', { output: interim }),
            ],
            answer('last', { output: last }),
          ],
        },
        { turns: [[{ type: 'delay', ms: 10 }, ...answer('child')]] },
      ],
      config: { tools: [sessionTools] },
    });
  }

  it('validates output once, at quiet: an invalid interim result then a valid last one ends done with it', async () => {
    const { agent } = interimThenLast({ word: 'maybe' }, { word: 'yes' });
    const events = await collect(agent.run({ input: 'x', model: exact(), output: word }));
    expect(final(events)).toMatchObject({ type: 'done', output: { word: 'yes' } });
  });

  it('a valid interim result then an invalid last one ends invalid_output through run.stopped error', async () => {
    const { agent } = interimThenLast({ word: 'no' }, { word: 'maybe' });
    const events = await collect(agent.run({ input: 'x', model: exact(), output: word }));
    expect(ofType(events, 'run.stopped')).toEqual([
      expect.objectContaining({
        outcome: 'error',
        error: expect.objectContaining({ kind: 'invalid_output' }) as unknown,
      }),
    ]);
    expect(final(events)).toMatchObject({ type: 'error', kind: 'invalid_output' });
  });
});

describe('the acknowledgement and the harness’s session id (D29 S1)', () => {
  const create = (...sessions: Record<string, unknown>[]): FakeStep => ({
    type: 'toolCall',
    name: 'session_create',
    args: { sessions },
  });
  const message = (to: () => string, text: string): FakeStep => ({
    type: 'toolCall',
    name: 'session_message',
    args: () => ({ messages: [{ session_id: to(), text }] }),
  });

  it('logs exactly run.started, session.created with the fake’s id, model.attempted ok, turn.started, text, turn.finished, run.stopped done', async () => {
    const { agent, logged } = fakeSetup({
      attempts: [{ sessionId: 'vendor-id-1', turns: [answer('hi')] }],
    });
    const events = await collect(agent.run({ input: 'x', model: exact() }));
    expect(types(events)).toEqual([
      'run.started',
      'session.created',
      'model.attempted',
      'turn.started',
      'text',
      'turn.finished',
      'run.stopped',
      'done',
    ]);
    expect(events[1]).toEqual(
      expect.objectContaining({
        type: 'session.created',
        sessionId: 'vendor-id-1',
        harness: 'fake-a',
        model: 'fake-model',
        tooling: 'full',
      }),
    );
    expect(events[1]).not.toHaveProperty('category');
    expect(events[2]).toMatchObject({ outcome: 'ok', sessionId: 'vendor-id-1' });
    expect(events[6]).toMatchObject({ outcome: 'done' });
    expect(logged.map((event) => event.type)).not.toContain('session.started');
  });

  it('mints no session id: no logged sessionId is a value randomUUID returned during the run', async () => {
    const minted: string[] = [];
    const original = globalThis.crypto.randomUUID.bind(globalThis.crypto);
    vi.spyOn(globalThis.crypto, 'randomUUID').mockImplementation(() => {
      const id = original();
      minted.push(id);
      return id;
    });
    const { agent, logged } = fakeSetup({
      attempts: [
        { turns: [[create({ prompt: 'c', model: 'review' }), ...answer('top')], answer('w')] },
        oneShot('child'),
      ],
      config: { tools: [sessionTools] },
    });
    await collect(agent.run({ input: 'x', model: exact() }));
    vi.restoreAllMocks();
    const ids = logged.flatMap((event) =>
      'sessionId' in event && typeof event.sessionId === 'string' ? [event.sessionId] : [],
    );
    expect(ids.length).toBeGreaterThan(0);
    expect(minted.length).toBeGreaterThan(0);
    for (const id of ids) expect(minted).not.toContain(id);
  });

  it('a resumed start logs model.attempted ok and turn.started, and no second session.created', async () => {
    const child = 'child-1';
    const { agent, fake, logged } = fakeSetup({
      attempts: [
        {
          turns: [
            [create({ prompt: 'c', model: 'review' }), ...answer('top')],
            [{ type: 'delay', ms: 10 }, message(() => child, 'again'), ...answer('woken')],
            answer('told'),
          ],
        },
        { sessionId: child, turns: [[...answer('first'), { type: 'endEvents' }]] },
        oneShot('resumed'),
      ],
      config: { tools: [sessionTools] },
    });
    const run = agent.run({ input: 'x', model: exact() });
    const { events, done } = reading(run);
    await done;
    expect(final(events)).toMatchObject({ type: 'done' });
    expect(fake.callsOf('start')[2]).toMatchObject({ spec: { resumeId: child } });
    expect(ofType(logged, 'session.created').filter((e) => e.sessionId === child)).toHaveLength(1);
    const own = logged.filter((e) => 'sessionId' in e && e.sessionId === child);
    const afterResume = own.slice(own.findIndex((e, i) => i > 0 && e.type === 'model.attempted'));
    expect(afterResume.slice(0, 2).map((e) => e.type)).toEqual(['model.attempted', 'turn.started']);
    expect(afterResume[0]).toMatchObject({ outcome: 'ok', sessionId: child });
  });

  it('ends the attempt unknown when a fake emits text before acknowledged', async () => {
    const { agent } = fakeSetup({ attempts: [{ skipsAcknowledged: true, turns: [answer('x')] }] });
    const events = await collect(agent.run({ input: 'x', model: exact() }));
    expect(ofType(events, 'session.created')).toHaveLength(0);
    expect(ofType(events, 'text')).toHaveLength(0);
    expect(final(events)).toMatchObject({ type: 'error', kind: 'unknown' });
  });

  it('a top session whose first cell fails transient before its acknowledgement logs model.attempted error with neither sessionId nor callId, then session.created on the second cell', async () => {
    const { agent } = twoCells([failsBeforeAck('transient')], [oneShot('second')]);
    const events = await collect(agent.run({ input: 'x', model: 'review' }));
    const attempted = ofType(events, 'model.attempted');
    expect(attempted[0]).toMatchObject({ outcome: 'error', harness: 'fake-a' });
    expect(attempted[0]).not.toHaveProperty('sessionId');
    expect(attempted[0]).not.toHaveProperty('callId');
    const firstCreated = events.findIndex((e) => e.type === 'session.created');
    expect(events.indexOf(attempted[0]!)).toBeLessThan(firstCreated);
    expect(events[firstCreated]).toMatchObject({ harness: 'fake-b', category: 'review' });
    expect(ofType(events, 'text').map((e) => e.delta)).toEqual(['second']);
    expect(final(events)).toMatchObject({ type: 'done', text: 'second' });
  });

  it('a child acknowledged at 10 ms that ends at 20 ms reports to its creator before the call returns at 50 ms, naming the id the result lists', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { agent, fake, logged } = fakeSetup({
      attempts: [
        {
          turns: [
            [
              create({ prompt: 'a', model: 'review' }, { prompt: 'b', model: 'review' }),
              ...answer('top'),
            ],
            answer('w'),
          ],
        },
        { gate: { delayMs: 10 }, turns: [[{ type: 'delay', ms: 10 }, ...answer('early')]] },
        { gate: { delayMs: 50 }, turns: [answer('late')] },
      ],
      config: { tools: [sessionTools] },
    });
    const { done } = reading(agent.run({ input: 'x', model: exact() }));
    await vi.advanceTimersByTimeAsync(30);
    const early = ofType(logged, 'message.sent');
    expect(early).toHaveLength(1);
    expect(ofType(logged, 'tool.called')).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(30);
    await done;
    const result = fake.toolResults.find((r) => r.name === 'session_create')!.result;
    const ids = (JSON.parse(result.text) as { sessions: { session_id: string }[] }).sessions.map(
      (entry) => entry.session_id,
    );
    expect(ids).toContain(early[0]!.from);
    const reported = logged.indexOf(early[0]!);
    const called = logged.findIndex((e) => e.type === 'tool.called');
    expect(reported).toBeLessThan(called);
  });
});

describe('failed resume and error sentences (D29 S2, S4, S10, S11)', () => {
  const create = (...sessions: Record<string, unknown>[]): FakeStep => ({
    type: 'toolCall',
    name: 'session_create',
    args: { sessions },
  });
  const message = (to: () => string, text: string): FakeStep => ({
    type: 'toolCall',
    name: 'session_message',
    args: () => ({ messages: [{ session_id: to(), text }] }),
  });
  const ids = (logged: readonly LogEvent[]): string[] =>
    ofType(logged, 'session.created')
      .filter((e) => e.parentSessionId !== undefined)
      .map((e) => e.sessionId);
  // The exchanges run within one tick, so a child's id is scripted rather than read from the log.
  const ending = (text: string, sessionId = 'child-1'): FakeAttempt => ({
    sessionId,
    turns: [[...answer(text), { type: 'endEvents' }]],
  });

  it('resumes an idle child whose events ended by one start with resumeId, the tool returning after the acknowledgement', async () => {
    const child = 'child-1';
    const { agent, fake, logged } = fakeSetup({
      attempts: [
        {
          turns: [
            [create({ prompt: 'c', model: 'review' }), ...answer('top')],
            [{ type: 'delay', ms: 10 }, message(() => child, 'again'), ...answer('woken')],
            answer('told'),
          ],
        },
        ending('first'),
        { gate: { delayMs: 20 }, turns: [answer('second')] },
      ],
      config: { tools: [sessionTools] },
    });
    const { done } = reading(agent.run({ input: 'x', model: exact() }));
    await done;
    const starts = fake.callsOf('start');
    expect(starts).toHaveLength(3);
    expect(starts[2]).toMatchObject({ spec: { resumeId: child } });
    const sent = ofType(logged, 'message.sent').find((e) => e.to === child)!;
    const resumedAck = ofType(logged, 'model.attempted').filter((e) => e.sessionId === child)[1]!;
    const calling = ofType(logged, 'tool.calling').find((e) => e.tool === 'session_message')!;
    const toolCalled = ofType(logged, 'tool.called').find((e) => e.callId === calling.callId)!;
    expect(resumedAck.seq).toBeLessThan(toolCalled.seq);
    expect(
      logged.some((e) => e.type === 'message.delivered' && e.messageId === sent.messageId),
    ).toBe(true);
  });

  it('a resume that fails invalid returns the sentence to its sender, the creator; no separate report, the message undelivered, the run goes on', async () => {
    const child = 'child-1';
    const { agent, fake, logged } = fakeSetup({
      attempts: [
        {
          turns: [
            [create({ prompt: 'c', model: 'review' }), ...answer('top')],
            [{ type: 'delay', ms: 10 }, message(() => child, 'again'), ...answer('woken')],
            answer('extra'),
          ],
        },
        ending('first'),
        failsBeforeAck('invalid'),
      ],
      config: { tools: [sessionTools] },
    });
    const { events, done } = reading(agent.run({ input: 'x', model: exact() }));
    await done;
    const result = fake.toolResults.find((r) => r.name === 'session_message')!.result;
    const sentence = errorSentence(child, { kind: 'invalid', message: '' });
    expect(result).toEqual({ ok: false, text: sentence });
    const sent = ofType(logged, 'message.sent').find((e) => e.to === child)!;
    expect(
      logged.some((e) => e.type === 'message.delivered' && e.messageId === sent.messageId),
    ).toBe(false);
    expect(ofType(logged, 'message.sent').filter((e) => e.from === child)).toHaveLength(1);
    expect(final(events)).toMatchObject({ type: 'done', text: 'woken' });
  });

  it('the same failed resume triggered by a sibling returns the sentence to the sibling, and the creator gets the child’s report', async () => {
    const ids2 = ['child-1', 'sibling-1'];
    const { agent, fake, logged } = fakeSetup({
      attempts: [
        {
          turns: [
            [
              create({ prompt: 'c', model: 'review' }, { prompt: 's', model: 'review' }),
              ...answer('top'),
            ],
            answer('r1'),
            answer('r2'),
            answer('r3'),
            answer('r4'),
          ],
        },
        ending('first'),
        // Acknowledged, and so messaging, only once the child's events have ended: a timer here raced the core.
        {
          sessionId: 'sibling-1',
          gate: 'manual',
          turns: [[message(() => ids2[0]!, 'from sibling'), ...answer('sibling')]],
        },
        failsBeforeAck('invalid'),
      ],
      config: {
        tools: [sessionTools],
        // A runner starved while the child's turn is applied: the order must hold through it.
        eventLog: [stallAt((e) => e.type === 'turn.finished' && e.sessionId === ids2[0], 50)],
      },
    });
    const { events, done } = reading(agent.run({ input: 'x', model: exact() }));
    await releaseAfterClose(fake, { ended: 1, held: 2 });
    await done;
    const [child, sibling] = ids2 as [string, string];
    const sentence = errorSentence(child, { kind: 'invalid', message: '' });
    const result = fake.toolResults.find((r) => r.name === 'session_message')!.result;
    expect(result).toEqual({ ok: false, text: sentence });
    const reports = ofType(logged, 'message.sent').filter((e) => e.from === child);
    expect(reports.map((e) => e.text)).toEqual(['first', sentence]);
    expect(reports[1]!.to).not.toBe(sibling);
    expect(final(events)).toMatchObject({ type: 'done' });
  });

  it('a session_message to an error session returns the sentence and logs no message.sent', async () => {
    const child = 'child-1';
    const { agent, fake, logged } = fakeSetup({
      attempts: [
        {
          turns: [
            [create({ prompt: 'c', model: 'review' }), ...answer('top')],
            [{ type: 'delay', ms: 10 }, message(() => child, 'again'), ...answer('woken')],
          ],
        },
        {
          sessionId: child,
          turns: [[{ type: 'acknowledged' }, { type: 'error', kind: 'auth', message: 'gone' }]],
        },
      ],
      config: { tools: [sessionTools] },
    });
    const { done } = reading(agent.run({ input: 'x', model: exact() }));
    await done;
    const result = fake.toolResults.find((r) => r.name === 'session_message')!.result;
    expect(result).toEqual({
      ok: false,
      text: errorSentence(child, { kind: 'auth', message: '' }),
    });
    expect(ofType(logged, 'message.sent').filter((e) => e.to === child)).toHaveLength(0);
  });

  it('a child ending in limit reports its sentence, never the fake’s message', async () => {
    const { agent, logged } = fakeSetup({
      attempts: [
        { turns: [[create({ prompt: 'c', model: 'review' }), ...answer('top')], answer('w')] },
        {
          turns: [
            [
              { type: 'acknowledged' },
              {
                type: 'error',
                kind: 'limit',
                message: 'vendor-secret-words',
                resetsAt: '2030-01-01T00:00:00.000Z',
              },
            ],
          ],
        },
      ],
      config: { tools: [sessionTools] },
    });
    await collect(agent.run({ input: 'x', model: exact() }));
    const child = ids(logged)[0]!;
    const report = ofType(logged, 'message.sent').find((e) => e.from === child)!;
    expect(report.text).toBe(
      errorSentence(child, { kind: 'limit', message: '', resetsAt: '2030-01-01T00:00:00.000Z' }),
    );
    expect(report.text).not.toContain('vendor-secret-words');
  });

  it('a top session whose one cell fails invalid before its acknowledgement fails the run invalid through stopRun', async () => {
    const { agent } = fakeSetup({ attempts: [failsBeforeAck('invalid')] });
    const events = await collect(agent.run({ input: 'x', model: exact() }));
    expect(ofType(events, 'run.stopped')).toEqual([
      expect.objectContaining({
        outcome: 'error',
        error: expect.objectContaining({ kind: 'invalid' }) as unknown,
      }),
    ]);
    expect(final(events)).toMatchObject({ type: 'error', kind: 'invalid' });
  });
});
