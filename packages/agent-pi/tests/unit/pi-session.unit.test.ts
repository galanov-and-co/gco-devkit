// The Pi adapter's sessions on the real `pi-durable` over a scripted `fetch`: the acknowledgement (D29 S1), a turn per
// settled submission and the inputs its answer covers, the observer's order, a failed turn's most exact error, and the
// turn's usage and cost from the conversation's ledger (D17).
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import type { UsageState } from '@earendil-works/pi-durable';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { HarnessEvent, SessionSpec } from '../../../agent/src/contracts.js';
import { RETRIES, RETRY_NOTE } from '../../../agent/src/declarations/defaults.js';
import { pi } from '../../../agent/src/declarations/pi.js';
import { sessionTools as sessionPreset } from '../../../agent/src/tools/presets.js';
import {
  piServer,
  type PiFrame,
  type PiReplay,
} from '../../../agent/tests/contract/replay/pi-server.js';
import { ledgerOf, type PiDeps } from '../../src/adapter.js';
import { createPiHarness } from '../../src/adapter.server.js';
import { sessionTools } from '../../src/tools.js';
import {
  answer,
  chatFetch,
  chunk,
  heldFetch,
  saying,
  toolCall,
  type ChatAnswer,
  type Held,
  type HeldFetch,
} from '../fake/chat-fetch.js';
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
  USAGE,
  type MockBody,
} from '../fake/pi-mock.js';
import { gate, wrappedPi } from '../fake/pi-wrapped.js';

/** One call's figures at the catalog's price for the mock model: what a turn of one call counts. */
const ONE = { input: USAGE.prompt_tokens, cached: 0, output: USAGE.completion_tokens };

const ours = {
  specs: [{ name: 'ours', description: 'Ours.', input: { type: 'object', properties: {} } }],
  call: () => Promise.resolve({ ok: true, text: 'ok' }),
};

const turnEnds = (events: readonly HarnessEvent[]) =>
  events.filter((e): e is Extract<HarnessEvent, { type: 'turnEnd' }> => e.type === 'turnEnd');
const texts = (events: readonly HarnessEvent[]) =>
  events.flatMap((e) => (e.type === 'text' ? [e.delta] : []));

interface Start {
  readonly spec?: Partial<SessionSpec>;
  readonly input?: string;
  readonly logDir?: string;
}

/** A session on a fresh adapter over `deps`, read as it goes. */
function started(deps: PiDeps, { spec = {}, input = 'the input', logDir }: Start = {}) {
  const harness = createPiHarness(deps)({
    runId: 'r1',
    ...(logDir === undefined ? {} : { logDir }),
  });
  const read = reading(harness.start(specOf(spec), input));
  const done = async () => {
    await read.session.close();
    await harness.end?.();
  };
  return { harness, read, done };
}

/** A session over a held `fetch`. */
function held(spec: Partial<SessionSpec> = {}) {
  const server = heldFetch();
  return { server, ...started({ open: openPi, fetch: server.fetch }, { spec }) };
}

/** The session's error of `kind`, its message containing `message`. */
const failed = (kind: string, message: string) => ({
  type: 'error',
  error: { kind, message: expect.stringContaining(message) as unknown },
});

/** Answers the next held request. */
const reply = async (server: HeldFetch, answered: ChatAnswer) =>
  (await server.next()).reply(answered);

describe('a Pi session’s acknowledgement (D29 S1)', () => {
  it('comes first and carries the created conversation’s id, then the input goes out', async () => {
    const wrapped = wrappedPi(chatFetch(answer('hi', USAGE)).fetch);
    const { read, done } = started(wrapped.deps);
    await read.turns(1);
    const id = wrapped.calls.find((call) => call.startsWith('observe:'))!.slice('observe:'.length);
    expect(read.events[0]).toEqual({ type: 'acknowledged', sessionId: id });
    expect(turnEnds(read.events)).toMatchObject([{ text: 'hi', continues: false }]);
    await done();
  });

  it('with spec.resumeId reopens that stored conversation, its history and the wake in the request, and counts only the new call', async () => {
    const logDir = mkdtempSync(join(tmpdir(), 'agent-pi-resume-'));
    try {
      const first = chatFetch(answer('one', USAGE));
      const one = started({ open: openPi, fetch: first.fetch }, { logDir });
      await one.read.turns(1);
      await one.done();
      const id = (one.read.events[0] as { sessionId: string }).sessionId;
      const second = chatFetch(answer('two', USAGE));
      const two = started(
        { open: openPi, fetch: second.fetch },
        { spec: { resumeId: id }, input: 'the wake', logDir },
      );
      await two.read.turns(1);
      expect(two.read.events[0]).toEqual({ type: 'acknowledged', sessionId: id });
      expect(usersOf(second.calls[0]!.body)).toEqual(['the input', 'the wake']);
      // The ledger the reopened conversation already held is the baseline, not part of the turn.
      expect(turnEnds(two.read.events)).toMatchObject([{ text: 'two', usage: ONE }]);
      await two.done();
    } finally {
      rmSync(logDir, { recursive: true, force: true });
    }
  });

  it('a stored conversation that is gone fails the start invalid, before any acknowledgement and with nothing sent', async () => {
    const server = chatFetch(answer('never', USAGE));
    const { read, done } = started(
      { open: openPi, fetch: server.fetch },
      { spec: { resumeId: '9' } },
    );
    await read.ended;
    expect(read.events).toMatchObject([{ type: 'error', error: { kind: 'invalid' } }]);
    expect(server.calls).toEqual([]);
    await done();
  });

  it('sends the session’s model, effort and its own tools', async () => {
    const { server, read, done } = held({ effort: 'high', tools: ours });
    const first = await server.next();
    expect(first.call.body).toMatchObject({
      model: 'openai/gpt-5-nano',
      reasoning: { effort: 'high' },
      tools: [{ function: { name: 'ours' } }],
    });
    first.reply(answer('hi', USAGE));
    await read.turns(1);
    await done();
  });
});

describe('a Pi session’s turns', () => {
  it('a tool round is one turn: both messages’ text streams, the turn ends with the answer, with both calls counted', async () => {
    const server = chatFetch(
      saying('calling', toolCall('ours', {}, USAGE)),
      answer('final after tool: 42', USAGE),
    );
    const { read, done } = started(
      { open: openPi, fetch: server.fetch },
      { spec: { tools: ours } },
    );
    await read.turns(1);
    expect(texts(read.events)).toEqual(['calling', 'final after tool: 42']);
    expect(turnEnds(read.events)).toMatchObject([
      {
        text: 'final after tool: 42',
        usage: { input: ONE.input * 2, cached: 0, output: ONE.output * 2 },
        cost: { source: 'estimated' },
        continues: false,
      },
    ]);
    await done();
  });

  it('a tool_calls finish with no tool call is the answer, as Pi takes it: the turn ends', async () => {
    const server = chatFetch({
      kind: 'stream',
      chunks: [chunk({ role: 'assistant', content: 'done' }, null), chunk({}, 'tool_calls', USAGE)],
    });
    const { read, done } = started({ open: openPi, fetch: server.fetch });
    await read.turns(1);
    expect(turnEnds(read.events)).toMatchObject([{ text: 'done', usage: ONE, continues: false }]);
    await done();
  });

  it('streams the answer as Pi commits it, each piece once, and the turn’s text is the whole answer', async () => {
    const { server, read, done } = held();
    await reply(server, {
      kind: 'stream',
      gapMs: 150,
      chunks: [
        chunk({ role: 'assistant', content: 'Hel' }, null),
        chunk({ content: 'lo' }, null),
        chunk({ content: ' world' }, null),
        chunk({}, 'stop', USAGE),
      ],
    });
    await read.turns(1);
    expect(texts(read.events).length).toBeGreaterThan(1);
    expect(texts(read.events).join('')).toBe('Hello world');
    expect(turnEnds(read.events)).toMatchObject([{ text: 'Hello world' }]);
    await done();
  });

  it('a steer inside a tool round is answered by that run: one turn end, continues: false', async () => {
    const { server, read, done } = held({ tools: ours });
    const first = await server.next();
    expect(await read.session.message('the steer')).toBe(true);
    first.reply(toolCall('ours', {}, USAGE));
    const second = await server.next();
    expect(usersOf(second.call.body)).toEqual(['the input', 'the steer']);
    second.reply(answer('both', USAGE));
    await read.turns(1);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(turnEnds(read.events)).toMatchObject([{ text: 'both', continues: false }]);
    await done();
  });

  it('a steer Pi answers with a later run keeps the session in its turn: continues: true, then that run’s own turn end, in order', async () => {
    const { server, read, done } = held();
    const first = await server.next();
    expect(await read.session.message('the steer')).toBe(true);
    first.reply(answer('one', USAGE));
    await reply(server, answer('two', USAGE));
    await read.turns(2);
    expect(read.events.slice(1)).toEqual([
      { type: 'text', delta: 'one' },
      expect.objectContaining({ type: 'turnEnd', text: 'one', usage: ONE, continues: true }),
      { type: 'text', delta: 'two' },
      expect.objectContaining({ type: 'turnEnd', text: 'two', usage: ONE, continues: false }),
    ]);
    await done();
  });

  it('after the final turn end a message() is not accepted; turn() wakes the session, and turn() during a turn sends nothing', async () => {
    const server = chatFetch(answer('one', USAGE), answer('two', USAGE));
    const { read, done } = started({ open: openPi, fetch: server.fetch });
    await read.turns(1);
    expect(await read.session.message('too late')).toBe(false);
    read.session.turn('the wake');
    read.session.turn('a second wake');
    await read.turns(2);
    expect(server.calls.map((call) => usersOf(call.body).at(-1))).toEqual([
      'the input',
      'the wake',
    ]);
    expect(turnEnds(read.events)).toMatchObject([
      { text: 'one', continues: false },
      { text: 'two', usage: ONE, continues: false },
    ]);
    await done();
  });

  it('a message() Pi refuses is not accepted', async () => {
    const { server, read, done } = held();
    const first = await server.next();
    const harness = read.session as unknown as { conversation: { submit: () => Promise<never> } };
    const submit = harness.conversation.submit;
    harness.conversation.submit = () => Promise.reject(new Error('refused'));
    expect(await read.session.message('the steer')).toBe(false);
    harness.conversation.submit = submit;
    first.reply(answer('one', USAGE));
    await read.turns(1);
    expect(turnEnds(read.events)).toMatchObject([{ continues: false }]);
    await done();
  });
});

describe('a Pi turn end that waits on a steer', () => {
  /** A session over a held `fetch` behind the wrapper. */
  function wrappedHeld() {
    const server = heldFetch();
    const wrapped = wrappedPi(server.fetch);
    return { server, wrapped, ...started(wrapped.deps) };
  }

  /** Answers the held first request with `one`, the session's `message()` submits held, and waits for its text. */
  async function oneHeld(first: Held, read: ReturnType<typeof started>['read']) {
    first.reply(answer('one', USAGE));
    await vi.waitFor(() => expect(texts(read.events)).toEqual(['one']));
    // Long enough for a turn end that does not wait to go out.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(turnEnds(read.events)).toEqual([]);
  }

  it('a message() admitted while the turn end reads its records is waited for: continues: true, then its own turn', async () => {
    const server = chatFetch(answer('one', USAGE), answer('two', USAGE));
    const wrapped = wrappedPi(server.fetch);
    const { read, done } = started(wrapped.deps);
    let steer: Promise<boolean> | undefined;
    wrapped.status = (status) => {
      steer ??= read.session.message('the steer');
      return status();
    };
    await read.turns(2);
    expect(await steer).toBe(true);
    expect(turnEnds(read.events)).toMatchObject([
      { text: 'one', continues: true },
      { text: 'two', continues: false },
    ]);
    await done();
  });

  it('a steer whose run ended before its submit() answered: the turn end waits, then continues: true', async () => {
    const { server, wrapped, read, done } = wrappedHeld();
    const first = await server.next();
    const submitting = gate();
    wrapped.submitGates.push(submitting);
    const steer = read.session.message('the steer');
    await oneHeld(first, read);
    submitting.release();
    expect(await steer).toBe(true);
    await reply(server, answer('two', USAGE));
    await read.turns(2);
    expect(turnEnds(read.events)).toMatchObject([
      { text: 'one', continues: true },
      { text: 'two', continues: false },
    ]);
    await done();
  });

  it('a second steer sent while the turn end waits on the first is waited for too', async () => {
    const { server, wrapped, read, done } = wrappedHeld();
    const first = await server.next();
    const [one, two] = [gate(), gate()];
    wrapped.submitGates.push(one, two);
    const steered = read.session.message('first steer');
    await oneHeld(first, read);
    const second = read.session.message('second steer');
    one.release();
    expect(await steered).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(turnEnds(read.events)).toEqual([]);
    two.release();
    expect(await second).toBe(true);
    const answers = (async () => {
      for (const text of ['two', 'three']) await reply(server, answer(text, USAGE));
    })();
    await vi.waitFor(() => expect(turnEnds(read.events).at(-1)?.continues).toBe(false));
    expect(turnEnds(read.events)[0]).toMatchObject({ text: 'one', continues: true });
    expect(server.calls.flatMap((call) => usersOf(call.body))).toEqual(
      expect.arrayContaining(['first steer', 'second steer']),
    );
    await read.session.close();
    await answers.catch(() => undefined);
    await done();
  });

  it('a steer whose submit() rejects after the run ended releases the turn end: continues: false', async () => {
    const { server, wrapped, read, done } = wrappedHeld();
    const first = await server.next();
    const submitting = gate();
    wrapped.submitGates.push(submitting);
    const steer = read.session.message('the steer');
    await oneHeld(first, read);
    submitting.reject(new Error('submit broke'));
    expect(await steer).toBe(false);
    await read.turns(1);
    expect(turnEnds(read.events)).toMatchObject([{ text: 'one', continues: false }]);
    await done();
  });

  it.each([
    { how: 'interrupt', error: 'aborted' },
    { how: 'kill', error: 'aborted' },
    { how: 'close', error: undefined },
  ] as const)(
    '$how() while the turn end waits on a steer ends the session with no turn end',
    async ({ how, error }) => {
      const { server, wrapped, read, done } = wrappedHeld();
      const first = await server.next();
      const submitting = gate();
      wrapped.submitGates.push(submitting);
      void read.session.message('the steer');
      await oneHeld(first, read);
      void read.session[how]();
      await read.ended;
      expect(turnEnds(read.events)).toEqual([]);
      if (error !== undefined)
        expect(read.events.at(-1)).toMatchObject({ type: 'error', error: { kind: error } });
      submitting.release();
      await done();
    },
  );

  it('a later run that settles before the first turn end is emitted waits behind it, in order', async () => {
    const { server, wrapped, read, done } = wrappedHeld();
    const first = await server.next();
    expect(await read.session.message('the steer')).toBe(true);
    const reading = gate();
    wrapped.status = async (status) => {
      await reading.held;
      return status();
    };
    first.reply(answer('one', USAGE));
    await reply(server, answer('two', USAGE));
    await wrapped.submissions[1]!.wait(BACKGROUND_CONTEXT);
    expect(turnEnds(read.events)).toEqual([]);
    reading.release();
    await read.turns(2);
    expect(read.events.slice(1)).toEqual([
      { type: 'text', delta: 'one' },
      expect.objectContaining({ type: 'turnEnd', text: 'one', continues: true }),
      { type: 'text', delta: 'two' },
      expect.objectContaining({ type: 'turnEnd', text: 'two', continues: false }),
    ]);
    await done();
  });
});

describe('a stopped or killed Pi session (D20)', () => {
  it('a stop before the acknowledgement ends the session aborted with nothing sent', async () => {
    const { server, read, done } = held();
    read.session.interrupt();
    await read.ended;
    expect(read.events).toMatchObject([{ type: 'error', error: { kind: 'aborted' } }]);
    expect(server.calls).toEqual([]);
    await done();
  });

  it('a stop while the conversation is being observed ends the session after its acknowledgement, with nothing submitted', async () => {
    const wrapped = wrappedPi(chatFetch(answer('never', USAGE)).fetch);
    const observing = (wrapped.observeGate = gate());
    const { read, done } = started(wrapped.deps);
    await read.next('acknowledged');
    read.session.interrupt();
    observing.release();
    await read.ended;
    expect(read.events).toMatchObject([
      { type: 'acknowledged' },
      { type: 'error', error: { kind: 'aborted' } },
    ]);
    // The observation that attached after the stop is detached at once.
    await vi.waitFor(() =>
      expect(wrapped.calls.filter((call) => call.startsWith('detach'))).toHaveLength(1),
    );
    expect(wrapped.calls.filter((call) => call.startsWith('submit'))).toEqual([]);
    await done();
  });

  it('a stop mid-turn fails it aborted with what the ledger counted by the abort’s end', async () => {
    const { server, read, done } = held({ tools: ours });
    await reply(server, toolCall('ours', {}, USAGE));
    await server.next();
    read.session.interrupt();
    await read.ended;
    expect(read.events.at(-1)).toMatchObject({
      type: 'error',
      error: { kind: 'aborted' },
      usage: ONE,
      cost: { source: 'estimated' },
    });
    await done();
  });

  it('a kill ends the session aborted at once, while the conversation’s abort() is still held', async () => {
    const server = heldFetch();
    const wrapped = wrappedPi(server.fetch);
    const { read, done } = started(wrapped.deps);
    await server.next();
    const aborting = (wrapped.abortGate = gate());
    read.session.kill();
    await read.ended;
    expect(read.events.at(-1)).toMatchObject({ type: 'error', error: { kind: 'aborted' } });
    aborting.release();
    await done();
  });

  it('an abort() that rejects mid-turn fails the session with its message', async () => {
    const server = heldFetch();
    const wrapped = wrappedPi(server.fetch);
    const { read, done } = started(wrapped.deps);
    await server.next();
    const aborting = (wrapped.abortGate = gate());
    read.session.interrupt();
    aborting.reject(new Error('abort broke'));
    await read.ended;
    expect(read.events.at(-1)).toMatchObject(failed('unknown', 'abort broke'));
    await done();
  });

  /** A run on the agent whose turn has counted one model call and is in its second. */
  async function midTurn() {
    const server = heldFetch();
    const { agent, logged } = mockAgent({ open: openPi, fetch: server.fetch });
    const run = agent.run({ input: 'the input', model: PI, tooling: 'builtin' });
    const read = (async () => {
      for await (const event of run) void event;
    })();
    await reply(server, toolCall('read', { path: 'missing.txt' }, USAGE));
    await server.next();
    const finished = () => logged.filter((event) => event.type === 'turn.finished');
    return { run, read, finished };
  }

  it('run.stop() logs the turn aborted with the tokens and the estimated cost the ledger counted before the stop', async () => {
    const { run, read, finished } = await midTurn();
    await run.stop();
    await read;
    expect(finished()).toMatchObject([
      { outcome: 'aborted', usage: ONE, cost: { source: 'estimated' } },
    ]);
  });

  it('run.kill() logs the turn aborted with zero usage and an unknown cost', async () => {
    const { run, read, finished } = await midTurn();
    await run.kill();
    await read;
    expect(finished()).toMatchObject([
      {
        outcome: 'aborted',
        usage: { input: 0, cached: 0, output: 0 },
        cost: { source: 'unknown' },
      },
    ]);
  });
});

describe('a Pi turn that failed', () => {
  it.each([
    [401, 'auth'],
    [429, 'limit'],
    [400, 'invalid'],
    [503, 'transient'],
  ] as const)('a %i fails the session %s, with no turn end', async (status, kind) => {
    const { read, done } = started({
      open: openPi,
      fetch: chatFetch({ kind: 'status', status }).fetch,
    });
    await read.ended;
    expect(turnEnds(read.events)).toEqual([]);
    expect(read.events.at(-1)).toMatchObject({ type: 'error', error: { kind } });
    await done();
  });

  it('a turn cut off after a paid call carries what the ledger counted for it', async () => {
    const { read, done } = started(
      {
        open: openPi,
        fetch: chatFetch(toolCall('ours', {}, USAGE), { kind: 'status', status: 500 }).fetch,
      },
      { spec: { tools: ours } },
    );
    await read.ended;
    expect(read.events.at(-1)).toMatchObject({
      type: 'error',
      error: { kind: 'transient' },
      usage: ONE,
      cost: { source: 'estimated' },
    });
    await done();
  });

  it.each([
    {
      name: 'a reason Pi gives no detail for',
      settled: { reason: 'turn_limit' },
      kind: 'unknown',
      message: 'turn_limit',
    },
    { name: 'an abort', settled: { reason: 'aborted' }, kind: 'aborted', message: 'aborted' },
    {
      name: 'a detail that is not the model’s',
      settled: { reason: 'turn_limit', detail: '3 turns' },
      kind: 'unknown',
      message: 'turn_limit: 3 turns',
    },
    {
      name: 'a detail',
      settled: { reason: 'model_error', detail: '429 slow down' },
      kind: 'limit',
      message: '429 slow down',
    },
  ])(
    'an input settled unanswered with $name fails the turn by it',
    async ({ settled, kind, message }) => {
      const server = heldFetch();
      const wrapped = wrappedPi(server.fetch);
      wrapped.wait = () => Promise.resolve({ status: 'unanswered', ...settled } as never);
      const { read, done } = started(wrapped.deps);
      await read.ended;
      expect(read.events.at(-1)).toMatchObject(failed(kind, message));
      await done();
    },
  );

  it('a wait() that rejects fails the turn, naming it', async () => {
    const server = heldFetch();
    const wrapped = wrappedPi(server.fetch);
    wrapped.wait = () => Promise.reject(new Error('the wait broke'));
    const { read, done } = started(wrapped.deps);
    await read.ended;
    expect(read.events.at(-1)).toMatchObject(failed('unknown', 'the wait broke'));
    await done();
  });

  it('an observation Pi ends as failed fails the turn, naming the failure', async () => {
    const server = heldFetch();
    const wrapped = wrappedPi(server.fetch);
    wrapped.viewEnd = { kind: 'failed', error: new Error('the view broke') } as never;
    const { read, done } = started(wrapped.deps);
    await read.ended;
    expect(read.events.at(-1)).toMatchObject(failed('unknown', 'the view broke'));
    await done();
  });
});

describe('a child’s report steered as its creator’s turn ends, through the core', () => {
  it('message.delivered is followed by a turn that answers it, and the run’s totals count every turn', async () => {
    const top = heldFetch();
    const child = chatFetch(answer('CHILD', USAGE));
    const fetchImpl: typeof fetch = async (input, init) => {
      const users = usersOf(await new Request(input, init).json());
      return (users[0] === 'the child' ? child : top).fetch(input, init);
    };
    const { agent, logged } = mockAgent(
      { open: openPi, fetch: fetchImpl },
      { tools: [sessionPreset] },
    );
    const run = agent.run({ input: 'the input', model: PI, tooling: 'builtin' });
    const events: unknown[] = [];
    const read = (async () => {
      for await (const event of run) events.push(event);
    })();
    await reply(
      top,
      toolCall(
        'session_create',
        { sessions: [{ prompt: 'the child', model: 'mock', tooling: 'none' }] },
        USAGE,
      ),
    );
    // The top's answer is held until the child's report is delivered to it.
    const answering = await top.next();
    while (!logged.some((event) => event.type === 'message.delivered'))
      await new Promise((resolve) => setTimeout(resolve, 5));
    answering.reply(answer('one', USAGE));
    const report = await top.next();
    expect(usersOf(report.call.body).at(-1)).toContain('CHILD');
    report.reply(answer('two', USAGE));
    await read;
    const topId = (
      logged.find((event) => event.type === 'session.created') as { sessionId: string }
    ).sessionId;
    const lines = logged.map((event) =>
      event.type === 'turn.finished' || event.type === 'turn.started'
        ? `${event.type}:${event.sessionId === topId ? 'top' : 'child'}`
        : event.type,
    );
    expect(lines.slice(lines.indexOf('message.delivered'))).toEqual([
      'message.delivered',
      'turn.finished:top',
      'turn.started:top',
      'turn.finished:top',
      'run.stopped',
    ]);
    const finished = logged.filter((event) => event.type === 'turn.finished');
    const sum = (key: 'input' | 'output') =>
      finished.reduce((total, event) => total + event.usage[key], 0);
    expect(events.at(-1)).toMatchObject({
      type: 'done',
      text: 'two',
      usage: { input: sum('input'), output: sum('output') },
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
      input: n.input,
      cacheWrite: n.cacheWrite,
      cacheRead: n.cacheRead,
      output: n.output,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: n.usd },
    });
    const usage = {
      models: { a: entry({ input: 1, cacheWrite: 10, cacheRead: 100, output: 1000, usd: 0.5 }) },
      tools: {
        'a-tool': entry({ input: 2, cacheWrite: 20, cacheRead: 200, output: 2000, usd: 0.25 }),
      },
    } as unknown as UsageState;
    expect(ledgerOf(usage)).toEqual({ input: 33, cached: 300, output: 3000, usd: 0.75 });
    expect(ledgerOf(undefined)).toEqual({ input: 0, cached: 0, output: 0, usd: 0 });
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
      output: [{ type: 'text', text: 'the result' }],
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
