// The Pi adapter's sessions on a scripted `Harness` (tests/fake/pi.ts): the acknowledgement and its place in the
// call order (D29 S1), a turn per Pi run with its coverage (D4), snapshots, and the estimated cost from the
// conversation's ledger (D17). The staged events start from a live case's captured ones
// (tests/fixtures/pi-events/input-text.json).
import type { AgentEvent, SnapshotEvent, UsageState } from '@earendil-works/pi-durable';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { HarnessEvent, HarnessSession, SessionSpec } from '../../../agent/src/contracts.js';
import { RETRIES, RETRY_NOTE } from '../../../agent/src/declarations/defaults.js';
import { pi } from '../../../agent/src/declarations/pi.js';
import { fal } from '../../../agent/src/providers/fal/provider.js';
import { sessionTools as sessionPreset } from '../../../agent/src/tools/presets.js';
import {
  piServer,
  type PiFrame,
  type PiReplay,
} from '../../../agent/tests/contract/replay/pi-server.js';
import { ledgerOf } from '../../src/adapter.js';
import { createPiHarness } from '../../src/adapter.server.js';
import { sessionTools } from '../../src/tools.js';
import {
  KEY,
  mockAgent,
  openPi,
  PI,
  reading,
  answering,
  calling,
  refusing,
  specOf,
  usersOf,
  type MockBody,
} from '../fake/pi-mock.js';
import { fakePi, gate, type FakePi } from '../fake/pi.js';

const flush = () => new Promise((resolve) => setImmediate(resolve));

/** A live case's watch: its attach snapshot and its batches, as `tests/live/contract.pi.live.test.ts` saved them. */
const LIVE = (
  JSON.parse(
    readFileSync(join(import.meta.dirname, '../fixtures/pi-events/input-text.json'), 'utf8'),
  ) as { watched: { snapshot: SnapshotEvent; batches: AgentEvent[][] }[] }
).watched[0]!;
/** The live case's events by type: the first of each. */
const live = new Map<string, AgentEvent>();
for (const event of LIVE.batches.flat()) if (!live.has(event.type)) live.set(event.type, event);
const captured = <T extends AgentEvent['type']>(type: T) =>
  structuredClone(live.get(type)) as Extract<AgentEvent, { type: T }>;
/** The live attach snapshot, staged: a batch carries one only on overflow. */
const snapshotOf = (over: Partial<SnapshotEvent> = {}): SnapshotEvent => ({
  ...structuredClone(LIVE.snapshot),
  ...over,
});

const runEnd = (...inputs: number[]): AgentEvent =>
  ({ ...captured('run_end'), inputs }) as unknown as AgentEvent;
const runStart = (...inputs: number[]): AgentEvent =>
  ({ ...captured('run_start'), inputs }) as unknown as AgentEvent;

/** The live case's ledger with its one model's figures scaled: `n` times its tokens and cost. */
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
    : { models: {}, tools: { 'a-tool': scaled } };
}
const usageChanged = (usage: UsageState): AgentEvent => ({ type: 'usage_changed', usage });
/** The live case's per-call figures. */
const UNIT = Object.values(captured('usage_changed').usage.models)[0]!;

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

  it('text a message never streamed as a delta is still emitted, once: a block that starts with text, a replaced message or block, a message that starts with text, and a whole message', async () => {
    const { fake, events } = start();
    await flush();
    const c = fake.conversation(1);
    const end = (text: string): AgentEvent =>
      ({
        type: 'message_end',
        entry: {
          model: [{ role: 'assistant', content: [{ type: 'text', text }], stopReason: 'stop' }],
          kind: 'pi.assistant',
        },
      }) as unknown as AgentEvent;
    const begin = {
      type: 'message_start',
      message: { role: 'assistant', content: [] },
    } as unknown as AgentEvent;
    await c.batch([
      begin,
      {
        type: 'message_update',
        usage: UNIT,
        changes: [
          { type: 'text_start', contentIndex: 0, block: { type: 'text', text: 'ab' } },
          { type: 'text_delta', contentIndex: 0, delta: 'cd' },
        ],
      } as unknown as AgentEvent,
      end('abcdef'),
    ]);
    // A partial's first commit replaces the whole message, and a later one a whole block.
    const update = (changes: object[]): AgentEvent =>
      ({ type: 'message_update', usage: UNIT, changes }) as unknown as AgentEvent;
    await c.batch([
      begin,
      update([
        {
          type: 'message',
          message: {
            role: 'assistant',
            content: [
              { type: 'thinking', thinking: 'hm' },
              { type: 'text', text: '1\n2' },
            ],
          },
        },
      ]),
      update([{ type: 'block', contentIndex: 1, block: { type: 'text', text: '1\n2\n3' } }]),
      update([{ type: 'text_delta', contentIndex: 1, delta: '\n4' }]),
      end('1\n2\n3\n4'),
    ]);
    // A message whose first commit already holds text.
    await c.batch([
      {
        type: 'message_start',
        message: { role: 'assistant', content: [{ type: 'text', text: 'xy' }] },
      } as unknown as AgentEvent,
    ]);
    await c.batch([end('xyz')]);
    // A message that arrived whole, in one commit.
    await c.batch([begin, end('whole'), runEnd(100)]);
    const texts = events.filter((e) => e.type === 'text').map((e) => e.delta);
    expect(texts).toEqual(['abcd', 'ef', '1\n2', '\n3', '\n4', 'xy', 'z', 'whole']);
    expect(turnEnds(events).map((e) => e.text)).toEqual(['whole']);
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

  it('a steer whose run ended before its submit() answered: the turn end waits for the answer, then leaves the session between turns', async () => {
    const { fake, session, events } = start();
    await flush();
    const c = fake.conversation(1);
    const answering = (c.submitGate = gate());
    const sent = session.message('steered');
    await flush();
    // Pi ran the steer in the running turn and ended it, naming the steer, before submit() answered its id.
    const ending = c.batch([...answer('both'), runEnd(100, 101)]);
    await flush();
    expect(turnEnds(events)).toEqual([]);
    c.submitGate = undefined;
    answering.release();
    expect(await sent).toBe(true);
    await ending;
    expect(turnEnds(events).map((e) => [e.text, e.continues])).toEqual([['both', false]]);
    session.turn('the wake');
    await flush();
    expect(c.submitted.map((each) => each.content)).toEqual(['the input', 'steered', 'the wake']);
    await c.batch([...answer('woken'), runEnd(102)]);
    expect(turnEnds(events).map((e) => [e.text, e.continues])).toEqual([
      ['both', false],
      ['woken', false],
    ]);
  });

  it('a steer answered after a run end that did not name it keeps the turn open: its own run is the next turn, with its usage', async () => {
    const { fake, session, events } = start();
    await flush();
    const c = fake.conversation(1);
    const answering = (c.submitGate = gate());
    const sent = session.message('late');
    await flush();
    // The commit that ended the run went first: its run_end names the input alone, and the steer's commit is behind it.
    const ending = c.batch([...answer('one'), usageChanged(ledger(1)), runEnd(100)]);
    await flush();
    expect(turnEnds(events)).toEqual([]);
    c.submitGate = undefined;
    answering.release();
    expect(await sent).toBe(true);
    await ending;
    expect(turnEnds(events).map((e) => [e.text, e.continues])).toEqual([['one', true]]);
    // The session is in a turn: a wake submits nothing.
    session.turn('the wake');
    await flush();
    expect(c.submitted.map((each) => each.content)).toEqual(['the input', 'late']);
    // Pi started a run of its own for the steer.
    await c.batch([...answer('two'), usageChanged(ledger(3)), runEnd(101)]);
    expect(turnEnds(events).map((e) => [e.text, e.continues, e.usage.input])).toEqual([
      ['one', true, UNIT.input],
      ['two', false, UNIT.input * 2],
    ]);
  });

  it('a second steer sent while the turn end waits on the first holds it too, until its own answer', async () => {
    const { fake, session, events } = start();
    await flush();
    const c = fake.conversation(1);
    const first = (c.submitGate = gate());
    const one = session.message('first');
    await flush();
    const ending = c.batch([...answer('one'), runEnd(100)]);
    await flush();
    const second = (c.submitGate = gate());
    const two = session.message('second');
    await flush();
    first.release();
    expect(await one).toBe(true);
    await flush();
    expect(turnEnds(events)).toEqual([]);
    second.release();
    expect(await two).toBe(true);
    await ending;
    expect(turnEnds(events).map((e) => [e.text, e.continues])).toEqual([['one', true]]);
  });

  it('a steer whose submit() rejects after the run ended releases the turn end, continues: false', async () => {
    const { fake, session, events } = start();
    await flush();
    const c = fake.conversation(1);
    const answering = (c.submitGate = gate());
    const sent = session.message('refused');
    await flush();
    const ending = c.batch([...answer('one'), runEnd(100)]);
    await flush();
    expect(turnEnds(events)).toEqual([]);
    answering.reject(new Error('the storage refused'));
    expect(await sent).toBe(false);
    await ending;
    expect(turnEnds(events).map((e) => [e.text, e.continues])).toEqual([['one', false]]);
  });

  it.each(['kill', 'interrupt', 'close'] as const)(
    'a steer whose submit() never answers does not hold the turn end past %s()',
    async (how) => {
      const { fake, session, events, ended } = start();
      await flush();
      const c = fake.conversation(1);
      c.submitGate = gate();
      void session.message('never answered');
      await flush();
      const ending = c.batch([...answer('one'), runEnd(100)]);
      await flush();
      expect(turnEnds(events)).toEqual([]);
      if (how === 'kill') session.kill();
      else if (how === 'interrupt') session.interrupt();
      else await session.close();
      // The held batch is let go, and the session's events end with no turn end.
      await ending;
      await ended;
      expect(turnEnds(events)).toEqual([]);
      expect(events.filter((e) => e.type === 'error').map((e) => e.error.kind)).toEqual(
        how === 'close' ? [] : ['aborted'],
      );
    },
  );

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

  it('turn() while a turn runs submits nothing: the wake is for a session between turns', async () => {
    const { fake, session } = start();
    await flush();
    const c = fake.conversation(1);
    session.turn('too early');
    await flush();
    expect(c.submitted.map((s) => s.content)).toEqual(['the input']);
  });

  it('kill() ends the session aborted at once, while the conversation’s abort() is still held', async () => {
    const { fake, session, events, ended } = start();
    await flush();
    const c = fake.conversation(1);
    c.abortGate = gate();
    const before = c.aborts.length;
    session.kill();
    await ended;
    expect(events.at(-1)).toMatchObject({ type: 'error', error: { kind: 'aborted' } });
    await flush();
    // The abort went out, with the background work, and has not answered.
    expect(c.aborts.slice(before)).toEqual([{ background: true }]);
    expect(fake.calls.filter((call) => call === 'aborted:1')).toHaveLength(1);
    c.abortGate.release();
    await session.close();
    expect(fake.calls.filter((call) => call === 'aborted:1')).toHaveLength(2);
  });

  it('an interrupt() while the events are being attached submits nothing, after the acknowledgement', async () => {
    const fake = fakePi();
    const attaching = gate();
    const watch = fake.deps.watch!;
    const deps = {
      ...fake.deps,
      watch: (async (...args: Parameters<typeof watch>) => {
        await attaching.held;
        return watch(...args);
      }) as typeof watch,
    };
    const session = createPiHarness(deps)({ runId: 'r1' }).start(spec(), 'the input');
    const events: HarnessEvent[] = [];
    const ended = (async () => {
      for await (const event of session.events) events.push(event);
    })();
    await flush();
    expect(events).toEqual([{ type: 'acknowledged', sessionId: '1' }]);
    session.interrupt();
    attaching.release();
    await ended;
    await flush();
    expect(events.at(-1)).toMatchObject({ type: 'error', error: { kind: 'aborted' } });
    expect(fake.calls.filter((call) => call.startsWith('submit:'))).toEqual([]);
    await session.close();
  });

  it('a kill() and close() while the events are being attached start no stream, and stop the one attached', async () => {
    const fake = fakePi();
    const attaching = gate();
    const watch = fake.deps.watch!;
    const deps = {
      ...fake.deps,
      watch: (async (...args: Parameters<typeof watch>) => {
        await attaching.held;
        return watch(...args);
      }) as typeof watch,
    };
    const session = createPiHarness(deps)({ runId: 'r1' }).start(spec(), 'the input');
    const events: HarnessEvent[] = [];
    const ended = (async () => {
      for await (const event of session.events) events.push(event);
    })();
    await flush();
    expect(events).toEqual([{ type: 'acknowledged', sessionId: '1' }]);
    session.kill();
    await session.close();
    await ended;
    attaching.release();
    await flush();
    const streams = fake.calls.filter((call) => /^(watch|start|stop):/.test(call));
    expect(streams).toEqual(['watch:1', 'stop:1']);
    expect(fake.calls.filter((call) => call.startsWith('submit:'))).toEqual([]);
  });

  it('a snapshot that arrives before a steer’s submit() answered waits for the answer, and closes both ids in one turn end', async () => {
    const { fake, session, events } = start();
    await flush();
    const c = fake.conversation(1);
    const answering = (c.submitGate = gate());
    const sent = session.message('steered');
    await flush();
    // The watcher fell behind: Pi's snapshot holds neither input, and submit() has not answered the steer's id.
    const arriving = c.batch([snapshotOf({ usage: ledger(2) })]);
    await flush();
    expect(turnEnds(events)).toEqual([]);
    answering.release();
    expect(await sent).toBe(true);
    await arriving;
    expect(turnEnds(events).map((e) => [e.coverage, e.continues])).toEqual([['count', false]]);
  });

  it('a submit() that rejects reports the message not accepted', async () => {
    const { fake, session } = start();
    await flush();
    fake.conversation(1).submitError = new Error('sealed');
    expect(await session.message('x')).toBe(false);
  });
});

describe('a Pi run’s opening, closing and end on the scripted Harness (D4, D16, D20)', () => {
  /** A run on the scripted `Harness`, with each storage an opening was handed. */
  const stored = () => {
    const fake = fakePi();
    const storages: { conversation(id: number, context: unknown): Promise<unknown> }[] = [];
    const open = fake.deps.open;
    const deps = {
      ...fake.deps,
      open: ((storage, ...rest) => {
        storages.push(storage);
        return open(storage, ...rest);
      }) as typeof open,
    };
    return { fake, storages, harness: createPiHarness(deps)({ runId: 'r1' }) };
  };

  it('the abort pass reaches a stored conversation that holds a submission and no task, and skips one that is gone', async () => {
    const fake = fakePi();
    fake.conversation(7);
    // 9 is named by the inspection and no longer stored.
    fake.inspected = [7, 9];
    start({}, fake);
    await flush();
    expect(fake.calls.filter((call) => /^(conversation|abort|aborted):/.test(call))).toEqual([
      'conversation:7',
      'conversation:9',
      'abort:1',
      'abort:7',
      'aborted:1',
      'aborted:7',
    ]);
    expect(fake.conversation(7).aborts).toEqual([{ background: true }]);
    expect(fake.calls.indexOf('aborted:7')).toBeLessThan(fake.calls.indexOf('submit:1'));
  });

  it('close() stops the stream only after the session’s own abort() has settled', async () => {
    const { fake, session } = start();
    await flush();
    const c = fake.conversation(1);
    c.abortGate = gate();
    session.kill();
    const closing = session.close();
    await flush();
    expect(fake.calls).not.toContain('stop:1');
    expect(fake.open.now).toBe(1);
    c.abortGate.release();
    await closing;
    expect(fake.calls.indexOf('stop:1')).toBeGreaterThan(fake.calls.lastIndexOf('aborted:1'));
    expect(fake.open.now).toBe(0);
  });

  it('close() rejects with the failure of its stream’s stop(), after the Harness is closed all the same', async () => {
    const { fake, session } = start();
    await flush();
    const c = fake.conversation(1);
    c.stopGate = gate();
    c.stopGate.reject(new Error('the stream would not stop'));
    await expect(session.close()).rejects.toThrow('the stream would not stop');
    expect(fake.open).toEqual({ now: 0, opened: 1, closed: 1 });
  });

  it('a Harness.close() that rejects fails that session’s close() alone: a later start reopens the Harness, and the run’s end resolves', async () => {
    const fake = fakePi();
    const harness = createPiHarness(fake.deps)({ runId: 'r1' });
    const first = harness.start(spec(), 'one');
    await flush();
    fake.closeError = new Error('the Harness would not close');
    await expect(first.close()).rejects.toThrow('the Harness would not close');
    const second = harness.start(spec(), 'two');
    const events: HarnessEvent[] = [];
    void (async () => {
      for await (const event of second.events) events.push(event);
    })();
    await flush();
    expect(events).toEqual([{ type: 'acknowledged', sessionId: '2' }]);
    expect(fake.open).toEqual({ now: 1, opened: 2, closed: 1 });
    await second.close();
    await expect(harness.end?.()).resolves.toBeUndefined();
    expect(fake.open).toEqual({ now: 0, opened: 2, closed: 2 });
  });

  it('a start made while the Harness is still closing opens the next one only once that close has settled', async () => {
    const fake = fakePi();
    const harness = createPiHarness(fake.deps)({ runId: 'r1' });
    const first = harness.start(spec(), 'one');
    await flush();
    fake.closeGate = gate();
    const closing = first.close();
    await flush();
    const second = harness.start(spec(), 'two');
    await flush();
    // The first Harness still holds the storage: nothing is opened beside it.
    expect(fake.calls.filter((call) => call === 'open' || call === 'close')).toEqual([
      'open',
      'close',
    ]);
    expect(fake.open).toEqual({ now: 1, opened: 1, closed: 0 });
    fake.closeGate.release();
    await closing;
    await flush();
    expect(fake.open).toEqual({ now: 1, opened: 2, closed: 1 });
    await second.close();
    await harness.end?.();
  });

  it('the run’s end waits for a Harness.close() still under way, and releases the transcripts after it', async () => {
    const { fake, storages, harness } = stored();
    const session = harness.start(spec(), 'one');
    await flush();
    fake.closeGate = gate();
    const closing = session.close();
    await flush();
    let ended = false;
    const end = (async () => {
      await harness.end?.();
      ended = true;
    })();
    await flush();
    expect(ended).toBe(false);
    // The storage the closing Harness still writes to is open.
    await expect(storages[0]!.conversation(1, undefined)).resolves.toBeUndefined();
    fake.closeGate.release();
    await closing;
    await end;
    expect(ended).toBe(true);
    await expect(storages[0]!.conversation(1, undefined)).rejects.toThrow(
      'MemoryStorage is closed',
    );
  });

  it('an opening that failed leaves nothing to close: the session’s close() and the run’s end resolve, and a later start opens anew', async () => {
    const fake = fakePi();
    const open = fake.deps.open;
    let fail = true;
    const deps = {
      ...fake.deps,
      open: ((...args) => {
        if (!fail) return open(...args);
        fail = false;
        return Promise.reject(new Error('the storage would not open'));
      }) as typeof open,
    };
    const harness = createPiHarness(deps)({ runId: 'r1' });
    const first = harness.start(spec(), 'one');
    const events: HarnessEvent[] = [];
    for await (const event of first.events) events.push(event);
    expect(events).toMatchObject([{ type: 'error' }]);
    await expect(first.close()).resolves.toBeUndefined();
    expect(fake.calls).toEqual([]);
    const second = harness.start(spec(), 'two');
    await flush();
    expect(fake.open).toEqual({ now: 1, opened: 1, closed: 0 });
    await second.close();
    await expect(harness.end?.()).resolves.toBeUndefined();
    expect(fake.open).toEqual({ now: 0, opened: 1, closed: 1 });
  });

  it('a Harness.close() that rejects on the run’s last session still lets the run’s end release its transcripts', async () => {
    const { fake, storages, harness } = stored();
    const session = harness.start(spec(), 'one');
    await flush();
    fake.closeError = new Error('the Harness would not close');
    await expect(session.close()).rejects.toThrow('the Harness would not close');
    await expect(harness.end?.()).resolves.toBeUndefined();
    await expect(storages[0]!.conversation(1, undefined)).rejects.toThrow(
      'MemoryStorage is closed',
    );
  });

  it('the run’s in-memory transcripts stay open past a closed Harness, and are released at the run’s end', async () => {
    const { fake, storages, harness } = stored();
    const session = harness.start(spec(), 'one');
    await flush();
    await session.close();
    expect(fake.open.now).toBe(0);
    await expect(storages[0]!.conversation(1, undefined)).resolves.toBeUndefined();
    await harness.end?.();
    await expect(storages[0]!.conversation(1, undefined)).rejects.toThrow(
      'MemoryStorage is closed',
    );
  });
});

describe('a child’s report steered as its creator’s run ends, through the core (D4)', () => {
  it('message.delivered is followed by a turn that answers it, and the run’s totals count that turn', async () => {
    const fake = fakePi();
    const { agent, logged } = mockAgent(fake.deps, { tools: [sessionPreset] });
    const run = agent.run({ input: 'the input', model: PI, tooling: 'builtin' });
    const events: unknown[] = [];
    const read = (async () => {
      for await (const event of run) events.push(event);
    })();
    while (fake.conversations.get(1)?.submitted.length !== 1) await flush();
    const top = fake.conversation(1);
    // The top session's model creates a child: the tool its extension offers, called as Pi calls it.
    const offered = (
      top.configured[0] as { extensions: { tools: ReturnType<typeof sessionTools> }[] }
    ).extensions[0]!.tools;
    const create = offered.find((tool) => tool.name === 'session_create')!;
    await create.execute(
      { sessions: [{ prompt: 'the child', model: 'mock', tooling: 'none' }] },
      { callId: 'call-1' } as never,
      {} as never,
    );
    while (fake.conversations.get(2)?.submitted.length !== 1) await flush();
    // The child's report reaches the top's message() while the commit that ends the top's run is in flight: Pi
    // answers the steer only after that commit, whose run_end names the input alone.
    const answering = (top.submitGate = gate());
    await fake.conversation(2).batch([...answer('CHILD'), usageChanged(ledger(1)), runEnd(101)]);
    expect(top.submitted.map((each) => each.content)).toEqual([
      'the input',
      expect.stringContaining('CHILD'),
    ]);
    const ending = top.batch([...answer('one'), usageChanged(ledger(1)), runEnd(100)]);
    await flush();
    top.submitGate = undefined;
    answering.release();
    await ending;
    // Pi started a run of its own for the report: the turn that answers it.
    await top.batch([...answer('two'), usageChanged(ledger(2)), runEnd(102)]);
    await read;
    const topId = (
      logged.find((event) => event.type === 'session.created') as { sessionId: string }
    ).sessionId;
    const line = (event: (typeof logged)[number]): string =>
      event.type === 'turn.finished' || event.type === 'turn.started'
        ? `${event.type}:${event.sessionId === topId ? 'top' : 'child'}`
        : event.type;
    const lines = logged.map(line);
    expect(lines.slice(lines.indexOf('message.sent'))).toEqual([
      'message.sent',
      'message.delivered',
      'turn.finished:top',
      'turn.started:top',
      'turn.finished:top',
      'run.stopped',
    ]);
    const finished = logged.filter((event) => event.type === 'turn.finished');
    expect(finished.map((event) => event.usage.input)).toEqual([
      UNIT.input,
      UNIT.input,
      UNIT.input,
    ]);
    expect(events.at(-1)).toMatchObject({
      type: 'done',
      text: 'two',
      usage: { input: UNIT.input * 3, output: UNIT.output * 3 },
    });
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

  it('two usage_changed ledgers in a run, the second adding a tool result’s own usage, both count', async () => {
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

  it('is unknown, never 0, when the ledger counted nothing or a request’s record names no figure', async () => {
    const free = start();
    await flush();
    await free.fake.conversation(1).batch([...answer('x'), runEnd(100)]);
    expect(turnEnds(free.events)[0]!.cost).toEqual({ source: 'unknown' });
    // Two requests in one turn, the second with no figure (provider.ts settles a model with no price so).
    const recorded = (cost: object) => ({
      diagnostics: [{ type: 'agent.attempt', timestamp: 0, details: { cost } }],
    });
    const unpriced = start();
    await flush();
    await unpriced.fake
      .conversation(1)
      .batch([
        ...answer('x', recorded({ source: 'estimated', usd: UNIT.cost.total })),
        ...answer('y', recorded({ source: 'unknown' })),
        runEnd(100),
        usageChanged(ledger(1)),
      ]);
    expect(turnEnds(unpriced.events)[0]!.cost).toEqual({ source: 'unknown' });
  });

  it('is reported when every request’s record is and their figures are the whole change, else estimated', async () => {
    const recorded = (cost: object) => ({
      diagnostics: [{ type: 'agent.attempt', timestamp: 0, details: { cost } }],
    });
    const all = start();
    await flush();
    await all.fake
      .conversation(1)
      .batch([
        ...answer('x', recorded({ source: 'reported', usd: UNIT.cost.total })),
        ...answer('y', recorded({ source: 'reported', usd: UNIT.cost.total })),
        runEnd(100),
        usageChanged(ledger(2)),
      ]);
    expect(turnEnds(all.events)[0]!.cost).toEqual({
      usd: UNIT.cost.total * 2,
      source: 'reported',
    });
    // The ledger holds more than the records name: a request with no record, a compaction's summary call for one.
    const more = start();
    await flush();
    await more.fake
      .conversation(1)
      .batch([
        ...answer('x', recorded({ source: 'reported', usd: UNIT.cost.total })),
        runEnd(100),
        usageChanged(ledger(2)),
      ]);
    expect(turnEnds(more.events)[0]!.cost).toEqual({
      usd: UNIT.cost.total * 2,
      source: 'estimated',
    });
    const mixed = start();
    await flush();
    await mixed.fake
      .conversation(1)
      .batch([
        ...answer('x', recorded({ source: 'reported', usd: UNIT.cost.total })),
        ...answer('y', recorded({ source: 'estimated', usd: UNIT.cost.total })),
        runEnd(100),
        usageChanged(ledger(2)),
      ]);
    expect(turnEnds(mixed.events)[0]!.cost).toEqual({
      usd: UNIT.cost.total * 2,
      source: 'estimated',
    });
  });
});

describe('a conversation’s ledger as one total (D17)', () => {
  it('sums both buckets: a cache write counts as input, a cache read as cached', () => {
    const entry = (n: {
      input: number;
      cacheWrite: number;
      cacheRead: number;
      output: number;
      usd: number;
    }) => ({
      ...UNIT,
      input: n.input,
      cacheWrite: n.cacheWrite,
      cacheRead: n.cacheRead,
      output: n.output,
      cost: { ...UNIT.cost, total: n.usd },
    });
    expect(
      ledgerOf({
        models: { a: entry({ input: 1, cacheWrite: 10, cacheRead: 100, output: 1000, usd: 0.5 }) },
        tools: {
          'a-tool': entry({ input: 2, cacheWrite: 20, cacheRead: 200, output: 2000, usd: 0.25 }),
        },
      }),
    ).toEqual({ input: 33, cached: 300, output: 3000, usd: 0.75 });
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

  it('an errored model message fails the turn by its own string, with no submission record in the batch', async () => {
    const { fake, events, ended } = start();
    await flush();
    await fake
      .conversation(1)
      .batch([...answer('', { stopReason: 'error', errorMessage: '503 upstream' }), runEnd(100)]);
    await ended;
    expect(events.slice(1)).toMatchObject([{ type: 'error', error: { kind: 'transient' } }]);
  });

  it('an overflow Pi recovers from by a compaction ends the turn with the answer, and the compaction’s tokens and cost in it', async () => {
    const { fake, events } = start();
    await flush();
    const c = fake.conversation(1);
    const overflow = '400: {"message":"This endpoint’s maximum context length is 128000 tokens."}';
    // Pi appends the errored message, compacts and prepares the request again, all in the one run.
    await c.batch(answer('', { stopReason: 'error', errorMessage: overflow }));
    await c.batch([
      { type: 'compaction_start', taskId: 5, reason: 'overflow', blocking: true } as never,
      // The summary call's usage is recorded with the model calls, under the summarizing model's key.
      usageChanged(ledger(2)),
    ]);
    await c.batch([
      ...answer('recovered'),
      runEnd(100),
      settled(100, 'done'),
      usageChanged(ledger(3)),
    ]);
    expect(events.slice(1).filter((e) => e.type !== 'text')).toEqual([
      {
        type: 'turnEnd',
        text: 'recovered',
        usage: { input: UNIT.input * 3, cached: 0, output: UNIT.output * 3 },
        cost: { usd: UNIT.cost.total * 3, source: 'estimated' },
        continues: false,
      },
    ]);
  });

  it.each([
    ['errored', { stopReason: 'error', errorMessage: '503 upstream' }],
    ['aborted', { stopReason: 'aborted' }],
  ])('an %s message the same run answers after is not the turn’s failure', async (_what, over) => {
    const { fake, events } = start();
    await flush();
    const c = fake.conversation(1);
    await c.batch(answer('cut', over));
    await c.batch([...answer('answered'), runEnd(100), settled(100, 'done')]);
    expect(turnEnds(events).map((e) => [e.text, e.continues])).toEqual([['answered', false]]);
    expect(events.filter((e) => e.type === 'error')).toEqual([]);
  });

  it('a run whose last message is the error fails with that error’s kind, whatever it answered before', async () => {
    const { fake, events, ended } = start();
    await flush();
    const c = fake.conversation(1);
    await c.batch(answer('calling', { stopReason: 'toolUse' }));
    await c.batch([
      ...answer('', { stopReason: 'error', errorMessage: '503 upstream' }),
      runEnd(100),
    ]);
    await ended;
    expect(events.at(-1)).toMatchObject({ type: 'error', error: { kind: 'transient' } });
    expect(turnEnds(events)).toEqual([]);
  });

  it('an overflow whose compaction failed fails the turn by the submission’s detail', async () => {
    const { fake, events, ended } = start();
    await flush();
    const c = fake.conversation(1);
    const overflow = '400: {"message":"maximum context length is 128000 tokens"}';
    await c.batch(answer('', { stopReason: 'error', errorMessage: overflow }));
    await c.batch([
      runEnd(100),
      settled(100, 'unanswered', { reason: 'model_error', detail: overflow }),
    ]);
    await ended;
    expect(events.at(-1)).toMatchObject({
      type: 'error',
      error: { kind: 'invalid', message: overflow },
    });
  });

  it('the submission’s detail is the turn’s failure where it and the run’s last message differ', async () => {
    const { fake, events, ended } = start();
    await flush();
    await fake
      .conversation(1)
      .batch([
        ...answer('', { stopReason: 'error', errorMessage: '400: too long' }),
        runEnd(100),
        settled(100, 'unanswered', { reason: 'model_error', detail: '503: the summary failed' }),
      ]);
    await ended;
    expect(events.at(-1)).toMatchObject({
      type: 'error',
      error: { kind: 'transient', message: '503: the summary failed' },
    });
  });

  it('of two submissions settled unanswered in one batch, the one with a detail gives the failure, whichever came first', async () => {
    const { fake, session, events, ended } = start();
    await flush();
    expect(await session.message('steered')).toBe(true);
    await fake
      .conversation(1)
      .batch([
        settled(100, 'unanswered', { reason: 'model_error', detail: '429: slow down' }),
        settled(101, 'unanswered', { reason: 'model_error' }),
        runEnd(100, 101),
      ]);
    await ended;
    expect(events.at(-1)).toMatchObject({ type: 'error', error: { kind: 'limit' } });
  });

  it('a submission settled unanswered with no detail fails by the run’s last message, when that is an error', async () => {
    const { fake, events, ended } = start();
    await flush();
    await fake
      .conversation(1)
      .batch([
        ...answer('', { stopReason: 'error', errorMessage: '429 slow down' }),
        runEnd(100),
        settled(100, 'unanswered', { reason: 'model_error' }),
      ]);
    await ended;
    expect(events.at(-1)).toMatchObject({ type: 'error', error: { kind: 'limit' } });
  });

  it('a submission settled unanswered with no detail, after a last message that is no error, fails the turn and ends no turn', async () => {
    const { fake, events, ended } = start();
    await flush();
    await fake
      .conversation(1)
      .batch([
        ...answer('half an answer'),
        runEnd(100),
        settled(100, 'unanswered', { reason: 'model_error' }),
      ]);
    await ended;
    expect(events.at(-1)).toMatchObject({ type: 'error', error: { kind: 'unknown' } });
    expect(turnEnds(events)).toEqual([]);
  });

  it('an aborted model message fails the turn aborted', async () => {
    const { fake, events, ended } = start();
    await flush();
    await fake.conversation(1).batch([...answer('cut', { stopReason: 'aborted' }), runEnd(100)]);
    await ended;
    expect(events.at(-1)).toMatchObject({ type: 'error', error: { kind: 'aborted' } });
    expect(turnEnds(events)).toEqual([]);
  });

  it('a submission Pi settled aborted fails the turn aborted, whatever its detail', async () => {
    const { fake, events, ended } = start();
    await flush();
    await fake
      .conversation(1)
      .batch([runEnd(100), settled(100, 'unanswered', { reason: 'aborted', detail: '500 x' })]);
    await ended;
    expect(events.at(-1)).toMatchObject({ type: 'error', error: { kind: 'aborted' } });
  });

  it('an unanswered submission this session never made does not fail its turn', async () => {
    const { fake, events } = start();
    await flush();
    await fake
      .conversation(1)
      .batch([
        settled(7, 'unanswered', { reason: 'model_error', detail: '500 x' }),
        ...answer('fine'),
        runEnd(100),
      ]);
    expect(events.at(-1)).toMatchObject({ type: 'turnEnd', text: 'fine', continues: false });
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

describe('what a stopped and a killed Pi turn log (D17)', () => {
  /** A run on the scripted Pi whose turn has counted one model call and is in its second. */
  async function midTurn() {
    const fake = fakePi();
    const { agent, logged } = mockAgent(fake.deps);
    const run = agent.run({ input: 'the input', model: PI, tooling: 'none' });
    const read = (async () => {
      for await (const event of run) void event;
    })();
    while (fake.conversations.get(1)?.submitted.length !== 1) await flush();
    await fake.conversation(1).batch([...answer('calling'), usageChanged(ledger(1))]);
    return { run, read, logged };
  }
  const finished = (logged: readonly { type: string }[]) =>
    logged.filter((event) => event.type === 'turn.finished');

  it('run.stop() logs the turn aborted with the tokens and the estimated cost the ledger counted before the stop', async () => {
    const { run, read, logged } = await midTurn();
    await run.stop();
    await read;
    expect(finished(logged)).toMatchObject([
      {
        outcome: 'aborted',
        usage: { input: UNIT.input, cached: 0, output: UNIT.output },
        cost: { usd: UNIT.cost.total, source: 'estimated' },
      },
    ]);
  });

  it('run.kill() logs the turn aborted with zero usage and an unknown cost', async () => {
    const { run, read, logged } = await midTurn();
    await run.kill();
    await read;
    expect(finished(logged)).toMatchObject([
      {
        outcome: 'aborted',
        usage: { input: 0, cached: 0, output: 0 },
        cost: { source: 'unknown' },
      },
    ]);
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
    vi.unstubAllEnvs();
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

  it('an overflow the real Pi recovers from: the 400, the summary call and the answer are one turn, ended with the answer', async () => {
    const sse = (text: string): Response =>
      new Response(answering('x', text).response.body, {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
      });
    const sent: string[] = [];
    const fetchImpl: typeof fetch = async (input, init) => {
      const users = usersOf(await new Request(input, init).json());
      if (users.some((user) => user.includes('<conversation>'))) {
        sent.push('summary');
        return sse('SUMMARY');
      }
      if (users.at(-1) === 'third' && !sent.includes('overflow')) {
        sent.push('overflow');
        const message = 'This endpoint’s maximum context length is 128000 tokens.';
        return new Response(JSON.stringify({ error: { code: 400, message } }), {
          status: 400,
          headers: { 'content-type': 'application/json' },
        });
      }
      sent.push('answer');
      return sse(`ANSWER-${String(sent.length)}`);
    };
    const harness = createPiHarness({ open: openPi, fetch: fetchImpl })({ runId: 'r1' });
    // An unlisted model has Pi's default window: two long inputs leave it something to cut.
    const read = reading(
      harness.start(specOf({ model: 'mock/unlisted-model' }), 'alpha '.repeat(24_000)),
    );
    const turns = (): Extract<HarnessEvent, { type: 'turnEnd' }>[] => turnEnds(read.events);
    // Each wait is on the turn's own end, a turnEnd or an error: no deadline.
    await read.turns(1);
    read.session.turn('beta '.repeat(24_000));
    await read.turns(2);
    read.session.turn('third');
    await read.turns(3);
    expect(sent).toEqual(['answer', 'answer', 'overflow', 'summary', 'answer']);
    expect(read.events.filter((e) => e.type === 'error')).toEqual([]);
    expect(turns().map((e) => [e.text, e.continues])).toEqual([
      ['ANSWER-1', false],
      ['ANSWER-2', false],
      ['ANSWER-5', false],
    ]);
    // The refused request counted nothing; the summary call and the answer are the turn's.
    expect(turns()[2]!.usage).toEqual({ input: 20, cached: 0, output: 10 });
    await read.session.close();
    await harness.end?.();
  });

  it.each(['openai/gpt-5-nano', 'anthropic/claude-haiku-4.5'])(
    'PI_CACHE_RETENTION in the host’s environment changes nothing in the chat body sent for %s',
    async (model) => {
      const bodyWith = async (retention: string | undefined): Promise<unknown> => {
        vi.stubEnv('PI_CACHE_RETENTION', retention);
        const bodies: unknown[] = [];
        const refuse: typeof fetch = async (input, init) => {
          bodies.push(await new Request(input, init).json());
          return new Response('{"error":{"code":500,"message":"refused"}}', { status: 500 });
        };
        const harness = createPiHarness({ open: openPi, fetch: refuse })({ runId: 'r1' });
        const read = reading(harness.start(specOf({ model }), 'hi'));
        await read.ended;
        await read.session.close();
        await harness.end?.();
        expect(bodies).toHaveLength(1);
        return bodies[0];
      };
      const plain = await bodyWith(undefined);
      const long = await bodyWith('long');
      expect(long).toEqual(plain);
      expect(JSON.stringify(plain)).not.toMatch(/prompt_cache_key|prompt_cache_retention|"ttl"/);
    },
  );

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

  it('bash runs on the allowlist alone: a variable of the process never reaches the command (D15)', async () => {
    vi.stubEnv('PI_UNIT_SECRET', 'not-for-the-shell');
    try {
      const server = serve([calling('hi', 'bash', { command: 'env' }), refusing('hi')]);
      await once(server, { tooling: 'builtin', builtin: 'all' });
      expect(server.requests).toHaveLength(2);
      const result = (server.requests[1]!.body as MockBody).messages.find(
        (message) => message.role === 'tool',
      );
      const output = JSON.stringify(result?.content);
      // The command ran, with a PATH to run on, and saw nothing else of the process.
      expect(output).toContain('PATH=');
      expect(output).not.toContain('PI_UNIT_SECRET');
      expect(output).not.toContain('not-for-the-shell');
    } finally {
      vi.unstubAllEnvs();
    }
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
  it('one 503 then a 200 gives two requests and done, the second resumed with RETRY_NOTE', async () => {
    const server = serve([
      refusing('the cut-off input', 503),
      answering('the cut-off input', 'ok'),
    ]);
    const { agent, logged } = mockAgent({ open: openPi, fetch: server.fetch });
    let last: unknown;
    for await (const event of agent.run({ input: 'the cut-off input', model: PI, tooling: 'none' }))
      last = event;
    expect(last).toMatchObject({ type: 'done', text: 'ok' });
    expect(server.requests).toHaveLength(2);
    expect(usersOf(server.requests[1]!.body)).toEqual(['the cut-off input', RETRY_NOTE]);
    const finished = logged.filter((event) => event.type === 'turn.finished');
    expect(finished).toHaveLength(2);
    expect(finished[0]).toMatchObject({ error: { kind: 'transient' }, retry: { n: 1 } });
    expect(finished[1]).not.toHaveProperty('error');
    expect(logged.filter((event) => event.type === 'session.created')).toHaveLength(1);
  });
});

describe('our tools as Pi tools (D13, D20)', () => {
  const tool = (call: SessionSpec['tools']['call'], maxResultChars?: number) =>
    sessionTools(
      {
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
      },
      'server',
    )[0]!;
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
