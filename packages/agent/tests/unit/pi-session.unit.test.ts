// The Pi adapter's sessions on a scripted `Harness` (tests/fake/pi.ts): the acknowledgement and its place in the
// call order (D29 S1), a turn per Pi run with its coverage (D4), snapshots, and the estimated cost from the
// conversation's ledger (D17). The staged events start from the probe's captured ones
// (tests/fixtures/pi-events/probe1.out) and from the live cases' (tests/fixtures/pi-events/).
import type { AgentEvent, UsageState } from '@earendil-works/pi-durable';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import type { HarnessEvent, HarnessSession, SessionSpec } from '../../src/contracts.js';
import { RETRIES, RETRY_NOTE } from '../../src/declarations/defaults.js';
import { createPiHarness } from '../../src/harnesses/pi/adapter.js';
import { pi } from '../../src/harnesses/pi/harness.js';
import { sessionTools } from '../../src/harnesses/pi/tools.js';
import { fal } from '../../src/providers/fal/provider.js';
import { piServer, type PiFrame, type PiReplay } from '../contract/replay/pi-server.js';
import {
  KEY,
  mockAgent,
  openPi,
  PI,
  reading,
  refusing,
  specOf,
  usersOf,
  type MockBody,
} from '../fake/pi-mock.js';
import { fakePi, gate, snapshotOf, type FakePi } from '../fake/pi.js';

const flush = () => new Promise((resolve) => setImmediate(resolve));

/** The probe's captured events by type: the first of each. */
const probe = new Map<string, AgentEvent>();
for (const line of readFileSync(
  join(import.meta.dirname, '../fixtures/pi-events/probe1.out'),
  'utf8',
).split('\n')) {
  const match = /^EVENT (\w+): (.*)$/.exec(line);
  if (match && !probe.has(match[1]!)) probe.set(match[1]!, JSON.parse(match[2]!) as AgentEvent);
}
const captured = <T extends AgentEvent['type']>(type: T) =>
  structuredClone(probe.get(type)) as Extract<AgentEvent, { type: T }>;

const runEnd = (...inputs: number[]): AgentEvent =>
  ({ ...captured('run_end'), inputs }) as unknown as AgentEvent;
const runStart = (...inputs: number[]): AgentEvent =>
  ({ ...captured('run_start'), inputs }) as unknown as AgentEvent;

/** The probe's ledger with its one model's figures scaled: `n` times its tokens and cost. */
function ledger(n: number, bucket: 'models' | 'tools' = 'models'): UsageState {
  const [key, entry] = Object.entries(captured('usage_changed').usage.models)[0]!;
  const scaled = {
    ...entry,
    input: entry.input * n,
    output: entry.output * n,
    totalTokens: entry.totalTokens * n,
    cost: { ...entry.cost, total: entry.cost.total * n },
  };
  return bucket === 'models'
    ? { models: { [key]: scaled }, tools: {} }
    : { models: {}, tools: { compaction: scaled } };
}
const usageChanged = (usage: UsageState): AgentEvent => ({ type: 'usage_changed', usage });
/** The probe's per-call figures. */
const UNIT = captured('usage_changed').usage.models['mock/mock-1']!;

/** A finished model message, as its `message_end` carries it. */
const answer = (text: string, over: object = {}): AgentEvent[] => [
  { type: 'message_start', message: { role: 'assistant', content: [] } } as unknown as AgentEvent,
  {
    type: 'message_update',
    usage: UNIT,
    changes: [{ type: 'text_delta', contentIndex: 0, delta: text }],
  },
  {
    type: 'message_end',
    entry: {
      model: [
        { role: 'assistant', content: [{ type: 'text', text }], stopReason: 'stop', ...over },
      ],
      kind: 'pi.assistant',
    },
  } as unknown as AgentEvent,
];

const settled = (id: number, status: 'done' | 'unanswered', over: object = {}): AgentEvent =>
  ({
    ...captured('submission'),
    record: { ...captured('submission').record, id, status, ...over },
  }) as AgentEvent;

const spec = (over: Partial<SessionSpec> = {}): SessionSpec => ({
  // A model Pi's catalog prices.
  model: 'openai/gpt-5-nano',
  access: { kind: 'apiKey', provider: 'fal', apiKey: 'the-key', endpoint: fal.text },
  tooling: 'none',
  builtin: null,
  tools: { specs: [], call: () => Promise.resolve({ ok: true, text: 'ok' }) },
  workspace: false,
  mcp: {},
  keepTranscript: false,
  ...over,
});

interface Started {
  readonly fake: FakePi;
  readonly session: HarnessSession;
  readonly events: HarnessEvent[];
  /** Resolves once the session's events have ended. */
  readonly ended: Promise<void>;
}

function start(over: Partial<SessionSpec> = {}, fake = fakePi(), input = 'the input'): Started {
  const session = createPiHarness(fake.deps)({ runId: 'r1' }).start(spec(over), input);
  const events: HarnessEvent[] = [];
  const ended = (async () => {
    for await (const event of session.events) events.push(event);
  })();
  return { fake, session, events, ended };
}

const turnEnds = (events: readonly HarnessEvent[]) =>
  events.filter((e): e is Extract<HarnessEvent, { type: 'turnEnd' }> => e.type === 'turnEnd');

describe('a Pi session’s acknowledgement (D29 S1)', () => {
  it('carries the created conversation’s id, after the abort pass and before watchEvents and submit()', async () => {
    const fake = fakePi();
    const held = gate();
    const watch = fake.deps.watch!;
    const { events } = start(
      {},
      {
        ...fake,
        deps: {
          ...fake.deps,
          watch: async (...args) => {
            await held.held;
            return watch(...args);
          },
        },
      },
    );
    await flush();
    // Acknowledged, with the events not yet attached and nothing submitted.
    expect(events).toEqual([{ type: 'acknowledged', sessionId: '1' }]);
    expect(fake.calls).toEqual([
      'open',
      'create',
      'inspect',
      'abort:1',
      'aborted:1',
      'configure:1',
    ]);
    held.release();
    await flush();
    expect(fake.calls.slice(6)).toEqual(['watch:1', 'start:1', 'submit:1']);
    expect(fake.conversation(1).submitted).toMatchObject([{ content: 'the input' }]);
  });

  it('with spec.resumeId opens that stored conversation, acknowledges its id and submits the input', async () => {
    const fake = fakePi();
    fake.conversation(7);
    const { events } = start({ resumeId: '7' }, fake, 'the wake');
    await flush();
    expect(events).toEqual([{ type: 'acknowledged', sessionId: '7' }]);
    expect(fake.calls).not.toContain('create');
    expect(fake.calls.slice(0, 2)).toEqual(['open', 'conversation:7']);
    expect(fake.conversation(7).submitted).toMatchObject([{ content: 'the wake' }]);
  });

  it('a stored conversation that is gone fails the start invalid, before any acknowledgement', async () => {
    const { events, ended, fake } = start({ resumeId: '9' });
    await ended;
    expect(events).toMatchObject([{ type: 'error', error: { kind: 'invalid' } }]);
    expect(fake.calls).not.toContain('submit:9');
  });

  it('selects the session’s model, effort and its own extension before submitting', async () => {
    const { fake } = start({ effort: 'high' });
    await flush();
    expect(fake.conversation(1).configured).toMatchObject([
      {
        model: { provider: 'openrouter', modelId: 'openai/gpt-5-nano' },
        thinkingLevel: 'high',
        extensions: [{ name: 'session-1' }],
      },
    ]);
  });
});

describe('a Pi session’s turns (D4)', () => {
  it('one Pi run with two model calls gives one turnEnd, with the last message’s text', async () => {
    const { fake, events } = start();
    await flush();
    const c = fake.conversation(1);
    await c.batch([runStart(100), captured('turn_start')]);
    await c.batch(answer('calling'));
    await c.batch([captured('turn_end'), captured('turn_start')]);
    await c.batch(answer('final after tool: 42'));
    await c.batch([
      captured('turn_end'),
      runEnd(100),
      settled(100, 'done'),
      usageChanged(ledger(2)),
    ]);
    expect(turnEnds(events)).toEqual([
      {
        type: 'turnEnd',
        text: 'final after tool: 42',
        usage: { input: UNIT.input * 2, cached: 0, output: UNIT.output * 2 },
        cost: { usd: UNIT.cost.total * 2, source: 'estimated' },
        continues: false,
      },
    ]);
    expect(events.filter((e) => e.type === 'text').map((e) => e.delta)).toEqual([
      'calling',
      'final after tool: 42',
    ]);
  });

  it('a submission queued as the turn ends continues: true at the first run_end, false at the one naming it', async () => {
    const { fake, session, events } = start();
    await flush();
    const c = fake.conversation(1);
    expect(await session.message('queued')).toBe(true);
    expect(c.submitted[1]).toMatchObject({ content: 'queued', whenBusy: 'steer' });
    await c.batch([...answer('one'), runEnd(100)]);
    await c.batch([...answer('two'), runEnd(101)]);
    expect(turnEnds(events).map((e) => [e.text, e.continues])).toEqual([
      ['one', true],
      ['two', false],
    ]);
  });

  it('a steer appended to the running run gives one turnEnd, continues: false', async () => {
    const { fake, session, events } = start();
    await flush();
    const c = fake.conversation(1);
    expect(await session.message('steered')).toBe(true);
    await c.batch([...answer('both'), runEnd(100, 101)]);
    expect(turnEnds(events).map((e) => [e.text, e.continues])).toEqual([['both', false]]);
  });

  it('a background compaction still live at run_end gives continues: false', async () => {
    const { fake, events } = start();
    await flush();
    const c = fake.conversation(1);
    await c.batch([
      { type: 'compaction_start', taskId: 5, reason: 'threshold', blocking: false } as never,
      ...answer('done'),
      runEnd(100),
    ]);
    expect(turnEnds(events).map((e) => e.continues)).toEqual([false]);
  });

  it('after the final turnEnd a message() is not accepted and submits nothing; turn() submits, and a mid-turn message() is accepted', async () => {
    const { fake, session } = start();
    await flush();
    const c = fake.conversation(1);
    await c.batch([...answer('one'), runEnd(100)]);
    expect(await session.message('too late')).toBe(false);
    expect(c.submitted).toHaveLength(1);
    session.turn('the wake');
    await flush();
    expect(c.submitted.map((s) => s.content)).toEqual(['the input', 'the wake']);
    expect(c.submitted[1]!.whenBusy).toBeUndefined();
    expect(await session.message('mid-turn')).toBe(true);
    expect(c.submitted[2]).toMatchObject({ content: 'mid-turn', whenBusy: 'steer' });
  });

  it('a submit() that rejects reports the message not accepted', async () => {
    const { fake, session } = start();
    await flush();
    fake.conversation(1).submitError = new Error('sealed');
    expect(await session.message('x')).toBe(false);
  });
});

describe('a Pi session at a snapshot (D4)', () => {
  it('with no run, closes every accepted id not in its inbox, by count and with no text', async () => {
    const { fake, session, events } = start();
    await flush();
    const c = fake.conversation(1);
    expect(await session.message('queued')).toBe(true);
    await c.batch(answer('lost with the overflow'));
    await c.batch([snapshotOf({ usage: ledger(3) })]);
    expect(turnEnds(events)).toEqual([
      {
        type: 'turnEnd',
        text: '',
        usage: { input: UNIT.input * 3, cached: 0, output: UNIT.output * 3 },
        cost: { usd: UNIT.cost.total * 3, source: 'estimated' },
        continues: false,
        coverage: 'count',
      },
    ]);
  });

  it('whose run holds only a later id closes the earlier id and keeps the turn open', async () => {
    const { fake, session, events } = start();
    await flush();
    const c = fake.conversation(1);
    expect(await session.message('queued')).toBe(true);
    await c.batch([snapshotOf({ run: { inputs: [101 as never] } })]);
    expect(turnEnds(events).map((e) => [e.text, e.continues, e.coverage])).toEqual([
      ['', true, 'count'],
    ]);
    await c.batch([...answer('two'), runEnd(101)]);
    expect(turnEnds(events).map((e) => [e.text, e.continues])).toEqual([
      ['', true],
      ['two', false],
    ]);
  });

  it('whose inbox still holds the id closes nothing', async () => {
    const { fake, events } = start();
    await flush();
    await fake
      .conversation(1)
      .batch([snapshotOf({ inbox: [{ id: 100 as never, mode: 'followUp' }] })]);
    expect(turnEnds(events)).toEqual([]);
  });

  it('a snapshot-closed turn costs the snapshot’s ledger minus the previous baseline', async () => {
    const { fake, session, events } = start();
    await flush();
    const c = fake.conversation(1);
    await c.batch([...answer('one'), runEnd(100), usageChanged(ledger(2))]);
    session.turn('next');
    await flush();
    await c.batch([snapshotOf({ usage: ledger(5) })]);
    expect(turnEnds(events).map((e) => e.cost)).toEqual([
      { usd: UNIT.cost.total * 2, source: 'estimated' },
      { usd: UNIT.cost.total * 5 - UNIT.cost.total * 2, source: 'estimated' },
    ]);
  });
});

describe('a Pi turn’s cost (D17)', () => {
  it('starts from the attach snapshot’s ledger, never the session total', async () => {
    const fake = fakePi();
    fake.conversation(7).snapshot = snapshotOf({ usage: ledger(10) });
    const { events } = start({ resumeId: '7' }, fake);
    await flush();
    await fake.conversation(7).batch([...answer('x'), runEnd(100), usageChanged(ledger(11))]);
    expect(turnEnds(events)[0]).toMatchObject({
      usage: { input: UNIT.input, output: UNIT.output },
      cost: { usd: expect.closeTo(UNIT.cost.total, 12) as unknown, source: 'estimated' },
    });
  });

  it('two usage_changed ledgers in a run, one from a compaction, both count', async () => {
    const { fake, events } = start();
    await flush();
    const c = fake.conversation(1);
    await c.batch([usageChanged(ledger(1))]);
    const both: UsageState = { models: ledger(1).models, tools: ledger(2, 'tools').tools };
    await c.batch([...answer('x'), runEnd(100), usageChanged(both)]);
    expect(turnEnds(events)[0]!.cost).toEqual({ usd: UNIT.cost.total * 3, source: 'estimated' });
    expect(turnEnds(events)[0]!.usage).toEqual({
      input: UNIT.input * 3,
      cached: 0,
      output: UNIT.output * 3,
    });
  });

  it('is unknown, never 0, when the ledger counted nothing or the model has no price', async () => {
    const free = start();
    await flush();
    await free.fake.conversation(1).batch([...answer('x'), runEnd(100)]);
    expect(turnEnds(free.events)[0]!.cost).toEqual({ source: 'unknown' });
    const unlisted = start({ model: 'openai/does-not-exist-zz9' });
    await flush();
    await unlisted.fake
      .conversation(1)
      .batch([...answer('x'), runEnd(100), usageChanged(ledger(1))]);
    expect(turnEnds(unlisted.events)[0]!.cost).toEqual({ source: 'unknown' });
  });
});

describe('a Pi turn that failed', () => {
  it('ends the session with the classified error, and no turnEnd', async () => {
    const { fake, events, ended } = start();
    await flush();
    const detail = '401 {"detail":"Authentication is required to access this application."}';
    await fake
      .conversation(1)
      .batch([
        ...answer('', { stopReason: 'error', errorMessage: detail }),
        runEnd(100),
        settled(100, 'unanswered', { reason: 'model_error', detail }),
        usageChanged(ledger(0)),
      ]);
    await ended;
    expect(events.slice(1)).toMatchObject([
      { type: 'error', error: { kind: 'auth', message: detail } },
    ]);
    expect(events.at(-1)).not.toHaveProperty('usage');
    expect(events.at(-1)).not.toHaveProperty('cost');
  });

  it('a turn cut off after a paid call carries what the ledger counted for it (D29 S5)', async () => {
    const { fake, events, ended } = start();
    await flush();
    const c = fake.conversation(1);
    await c.batch([...answer('calling'), usageChanged(ledger(1))]);
    await c.batch([
      ...answer('', { stopReason: 'error', errorMessage: 'Connection error.' }),
      runEnd(100),
      settled(100, 'unanswered', { reason: 'model_error', detail: 'Connection error.' }),
    ]);
    await ended;
    expect(events.at(-1)).toEqual({
      type: 'error',
      error: expect.objectContaining({ kind: 'transient' }) as unknown,
      usage: { input: UNIT.input, cached: 0, output: UNIT.output },
      cost: { usd: UNIT.cost.total, source: 'estimated' },
    });
  });
});

describe('a Pi session against the mock server (D10, D12, D15, D29 S5)', () => {
  let replay: PiReplay | undefined;
  const dirs: string[] = [];
  const serve = (frames: PiFrame[]): PiReplay => (replay = piServer({ name: 'mock', frames }));
  const tempDir = (): string => {
    const dir = mkdtempSync(join(tmpdir(), 'agent-pi-session-'));
    dirs.push(dir);
    return dir;
  };

  afterEach(async () => {
    await replay?.close();
    replay = undefined;
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  /** One session to its end on a fresh adapter, then closed. */
  async function once(server: PiReplay, over: Partial<SessionSpec>, context = { runId: 'r1' }) {
    const harness = createPiHarness({ open: openPi, fetch: server.fetch })(context);
    const read = reading(harness.start(specOf(over), 'hi'));
    await read.ended;
    await read.session.close();
    await harness.end?.();
    return read.events;
  }

  const ours = {
    specs: [{ name: 'ours', description: 'Ours.', input: { type: 'object', properties: {} } }],
    call: () => Promise.resolve({ ok: true, text: 'ok' }),
  };

  it('offers the declaration’s tools per level, then ours', async () => {
    const server = serve([refusing('hi'), refusing('hi'), refusing('hi')]);
    await once(server, { tooling: 'none', builtin: null, tools: ours });
    await once(server, { tooling: 'builtin', builtin: 'read', tools: ours });
    await once(server, { tooling: 'builtin', builtin: 'all', tools: ours });
    const offered = server.requests.map((request) =>
      ((request.body as MockBody).tools ?? []).map((tool) => tool.function.name),
    );
    expect(offered).toEqual([
      ['ours'],
      [...pi.tools.read.server, 'ours'],
      [...pi.tools.all.server, 'ours'],
    ]);
    expect(offered[1]).toEqual(['read', 'ours']);
    expect(offered[2]).toEqual(['read', 'write', 'edit', 'bash', 'ours']);
  });

  it('the stored JSONL never contains the key', async () => {
    const logDir = tempDir();
    const server = serve([refusing('hi')]);
    await once(server, {}, { runId: 'r1', logDir } as never);
    const stored = join(logDir, 'r1', 'pi');
    const files = readdirSync(stored, { recursive: true, encoding: 'utf8' }).filter((name) =>
      name.includes('.'),
    );
    expect(files.length).toBeGreaterThan(0);
    const text = files.map((name) => readFileSync(join(stored, name), 'utf8')).join('\n');
    // The transcript is there, and the key is not.
    expect(text).toContain('hi');
    expect(text).not.toContain(KEY);
    expect(server.requests[0]!.headers['authorization']).toBe(`Key ${KEY}`);
  });

  it('two sessions with different schemas each send their own full response_format', async () => {
    const server = serve([refusing('one'), refusing('two')]);
    const harness = createPiHarness({ open: openPi, fetch: server.fetch })({ runId: 'r1' });
    const a = { type: 'object', properties: { a: { type: 'string' } } };
    const b = { type: 'object', properties: { b: { type: 'number' } } };
    const first = reading(harness.start(specOf({ output: a }), 'one'));
    const second = reading(harness.start(specOf({ output: b }), 'two'));
    await Promise.all([first.ended, second.ended]);
    await Promise.all([first.session.close(), second.session.close()]);
    await harness.end?.();
    const sent: Record<string, unknown> = Object.fromEntries(
      server.requests.map((request): [string, unknown] => [
        usersOf(request.body)[0]!,
        (request.body as MockBody).response_format,
      ]),
    );
    const format = (schema: object) => ({
      type: 'json_schema',
      json_schema: { name: 'output', schema, strict: true },
    });
    expect(sent).toEqual({ one: format(a), two: format(b) });
  });

  it('a resumed session’s clone carries its schema', async () => {
    const logDir = tempDir();
    const server = serve([refusing('hi'), refusing('hi')]);
    const schema = { type: 'object', properties: { a: { type: 'string' } } };
    const context = { runId: 'r1', logDir } as never;
    const [acknowledged] = await once(server, { output: schema }, context);
    expect(acknowledged).toMatchObject({ type: 'acknowledged' });
    const id = (acknowledged as { sessionId: string }).sessionId;
    // A new adapter on the stored conversation: the clone is rebuilt from the spec.
    const harness = createPiHarness({ open: openPi, fetch: server.fetch })(context);
    const read = reading(harness.start(specOf({ output: schema, resumeId: id }), 'again'));
    await read.ended;
    await read.session.close();
    await harness.end?.();
    expect(read.events[0]).toEqual({ type: 'acknowledged', sessionId: id });
    expect(server.requests).toHaveLength(2);
    expect((server.requests[1]!.body as MockBody).response_format).toEqual({
      type: 'json_schema',
      json_schema: { name: 'output', schema, strict: true },
    });
    expect(usersOf(server.requests[1]!.body)).toEqual(['hi', 'again']);
  });

  it('a 503 on every request gives exactly four chat requests, the last three resumed with RETRY_NOTE, then transient with retries: 3', async () => {
    const server = serve(Array.from({ length: 4 }, () => refusing('the cut-off input', 503)));
    const { agent, logged } = mockAgent({ open: openPi, fetch: server.fetch });
    let last: unknown;
    for await (const event of agent.run({ input: 'the cut-off input', model: PI, tooling: 'none' }))
      last = event;
    expect(last).toMatchObject({ type: 'error', kind: 'transient' });
    expect(RETRIES).toBe(3);
    expect(server.requests).toHaveLength(4);
    expect(server.unplayed()).toBe(0);
    expect(usersOf(server.requests[0]!.body)).toEqual(['the cut-off input']);
    for (const request of server.requests.slice(1)) {
      const users = usersOf(request.body);
      // The cut-off turn's user message once, and the note last: the reopened conversation, not a new one.
      expect(users.filter((text) => text === 'the cut-off input')).toHaveLength(1);
      expect(users.at(-1)).toBe(RETRY_NOTE);
    }
    const ids = new Set(server.requests.map((request) => request.headers['x-session-id']));
    expect(ids.size).toBe(1);
    const created = logged.filter((event) => event.type === 'session.created');
    expect(created).toHaveLength(1);
    // Pi itself retried nothing: one request per start.
    const finished = logged.filter((event) => event.type === 'turn.finished');
    expect(finished).toHaveLength(4);
    expect(finished.slice(0, 3).map((event) => event.retry?.n)).toEqual([1, 2, 3]);
    expect(finished[3]).not.toHaveProperty('retry');
    expect(finished[3]!.error).toMatchObject({ kind: 'transient', retries: RETRIES });
  });
});

describe('our tools as Pi tools (D13, D20)', () => {
  const tool = (call: SessionSpec['tools']['call'], maxResultChars?: number) =>
    sessionTools({
      builtin: null,
      tools: {
        specs: [
          {
            name: 'ours',
            description: 'Ours.',
            input: { type: 'object', properties: { code: { type: 'string' } } },
            ...(maxResultChars === undefined ? {} : { maxResultChars }),
          },
        ],
        call,
      },
    })[0]!;
  const api = { callId: 'call-1' } as never;
  const context = (signal?: AbortSignal) => ({ abortSignal: signal }) as never;

  it('calls the core with the vendor’s call id and arguments, and returns its text', async () => {
    const calls: unknown[] = [];
    const made = tool((call) => {
      calls.push(call);
      return Promise.resolve({ ok: true, text: 'the result' });
    });
    expect(await made.execute({ code: '7' }, api, context())).toEqual({
      content: [{ type: 'text', text: 'the result' }],
      isError: false,
    });
    expect(calls).toEqual([{ callId: 'call-1', name: 'ours', args: { code: '7' } }]);
  });

  it('a failed call is a tool error', async () => {
    const made = tool(() => Promise.resolve({ ok: false, text: 'no' }));
    expect(await made.execute({}, api, context())).toMatchObject({ isError: true });
  });

  it('a handler that never resolves does not hold up an abort: the call rejects on the signal', async () => {
    const made = tool(() => new Promise(() => undefined));
    const controller = new AbortController();
    const running = made.execute({}, api, context(controller.signal));
    const reason = new Error('the invocation was aborted');
    controller.abort(reason);
    await expect(running).rejects.toBe(reason);
    // And one already aborted when the call starts.
    await expect(made.execute({}, api, context(controller.signal))).rejects.toBe(reason);
  });
});
