// run.stop() and run.kill() (RFC §14, D27) on the one stopping routine in src/stop.ts, which the step cap and a
// session's error go through too: the interrupt, the timeout and the kill, `aborted` assigned by the core (D6), the
// run's end fixed once it begins to end, our handlers' AbortSignal, late tool results (D7), and close() (D20).
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';

import type { Run } from '../../src/agent.js';
import { resetBreaker } from '../../src/breaker.js';
import { RETRY_DELAYS_MS, RETRY_NOTE } from '../../src/declarations/defaults.js';
import type { LogEvent } from '../../src/events.js';
import { eventLogDir } from '../../src/log.server.js';
import { messageText } from '../../src/messages.js';
import { fakeDeclaration } from '../../src/testing/harness.js';
import {
  answer,
  oneShot,
  usage,
  type FakeAttempt,
  type FakeStep,
} from '../../src/testing/script.js';
import { defineTool, sessionTools, taskTools } from '../../src/tools/presets.js';
import { collect, exact, fakeSetup, final, ofType, reading, waitFor } from '../fake/agent.js';

const scratch = mkdtempSync(join(tmpdir(), 'agent-stop-test-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));
afterEach(() => {
  resetBreaker();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const flush = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

const create = (...sessions: Record<string, unknown>[]): FakeStep => ({
  type: 'toolCall',
  name: 'session_create',
  args: { sessions },
});

const ids = (logged: readonly LogEvent[]): string[] =>
  ofType(logged, 'session.created').map((event) => event.sessionId);

const ofSession = (logged: readonly LogEvent[], sessionId: string | undefined) =>
  logged.filter((e) => 'sessionId' in e && e.sessionId === sessionId);

/** A top session whose one turn has output and then holds until stopped. */
const holding = (extra: Partial<FakeAttempt> = {}): FakeAttempt => ({
  turns: [[{ type: 'text', delta: 'working' }, { type: 'hold' }]],
  ...extra,
});

/** Starts a run, reads it in the background, and stops it once `ready` holds. */
async function stopWhen(
  run: Run,
  ready: () => boolean,
  how: (run: Run) => Promise<void>,
): Promise<ReturnType<typeof reading> & { settled: Promise<void> }> {
  const reader = reading(run);
  await waitFor(ready, 'the run to be ready');
  return { ...reader, settled: how(run) };
}

describe('stop() (RFC §14)', () => {
  it('interrupts, records the usage a confirming fake reports in 10 ms, and logs exactly one run.stopped stopped', async () => {
    const { agent, fake, logged } = fakeSetup({
      attempts: [
        holding({
          interrupts: [
            {
              steps: [{ type: 'turnEnd', text: 'cut short', usage: usage(7, 3) }],
              confirmMs: 10,
            },
          ],
        }),
      ],
    });
    const run = agent.run({ input: 'x', model: exact(), runId: 's1' });
    const r = await stopWhen(
      run,
      () => ofType(logged, 'turn.started').length === 1,
      (x) => x.stop(),
    );
    await r.done;
    await r.settled;
    expect(fake.callsOf('interrupt')).toHaveLength(1);
    expect(fake.callsOf('kill')).toHaveLength(0);
    expect(ofType(logged, 'turn.finished')).toEqual([
      expect.objectContaining({ outcome: 'aborted', usage: usage(7, 3) }),
    ]);
    expect(ofType(logged, 'run.stopped')).toEqual([
      expect.objectContaining({ outcome: 'stopped' }),
    ]);
    expect(final(r.events)).toMatchObject({
      type: 'error',
      kind: 'aborted',
      message: 'run s1 stopped',
    });
    expect(r.events.some((e) => e.type === 'done')).toBe(false);
  });

  it('stop({ timeoutMs: 50 }) force-kills a fake that never confirms at 50 ms, not before; the handler sees its signal aborted; cost unknown', async () => {
    let signal: AbortSignal | undefined;
    const wait = defineTool({
      name: 'wait',
      description: 'waits',
      input: { type: 'object' },
      handler: (_args, context) => {
        signal = context.signal;
        return new Promise(() => undefined);
      },
    });
    const { agent, fake, logged } = fakeSetup({
      attempts: [
        {
          turns: [[{ type: 'toolCall', name: 'wait', args: {} }]],
          interrupts: [{ confirmMs: 'never' }],
        },
      ],
      config: { tools: [wait] },
    });
    const run = agent.run({ input: 'x', model: exact() });
    const reader = reading(run);
    await waitFor(() => ofType(logged, 'tool.calling').length === 1, 'the tool call');
    // The stop's wait runs on a faked clock: no kill at 49 ms, the kill at 50 ms.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const settled = run.stop({ timeoutMs: 50 });
    await vi.advanceTimersByTimeAsync(49);
    expect(fake.callsOf('kill')).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(fake.callsOf('kill')).toHaveLength(1);
    await vi.runOnlyPendingTimersAsync();
    vi.useRealTimers();
    const r = { ...reader, settled };
    await r.done;
    await r.settled;
    expect(signal?.aborted).toBe(true);
    expect(fake.callsOf('kill')).toHaveLength(1);
    expect(final(r.events)).toMatchObject({ type: 'error', kind: 'aborted' });
    expect(ofType(logged, 'turn.finished')).toEqual([
      expect.objectContaining({ outcome: 'aborted', cost: { source: 'unknown' } }),
    ]);
  });

  it('stop() during an attempt in flight that then fails starts no next cell', async () => {
    const { agent, fakes, logged } = fakeSetup({
      harnesses: [
        {
          declaration: fakeDeclaration({ id: 'fake-a' }),
          attempts: [
            { gate: 'manual', turns: [answer('never')], interrupts: [{ end: 'transient' }] },
          ],
        },
        { declaration: fakeDeclaration({ id: 'fake-b' }), attempts: [oneShot('b')] },
      ],
    });
    const run = agent.run({ input: 'x', model: 'review' });
    const r = await stopWhen(
      run,
      () => fakes[0]!.callsOf('start').length === 1,
      (x) => x.stop(),
    );
    await r.done;
    expect(fakes[1]!.calls).toHaveLength(0);
    expect(ofType(logged, 'model.attempted')).toEqual([
      expect.objectContaining({
        outcome: 'error',
        error: expect.objectContaining({ kind: 'aborted' }) as unknown,
      }),
    ]);
    expect(final(r.events)).toMatchObject({ type: 'error', kind: 'aborted' });
  });

  /** A top session that creates a child whose acknowledgement the test gates, then holds. */
  function childInFlight(child: FakeAttempt) {
    return fakeSetup({
      attempts: [
        {
          turns: [[create({ prompt: 'child', model: 'review' }), { type: 'hold' }]],
          interrupts: [{ confirmMs: 0 }],
        },
        child,
      ],
      config: { tools: [sessionTools] },
    });
  }

  /** An unacknowledged child's attempts, logged by its creator's call and item (D29 S1). */
  const ofItem = (logged: readonly LogEvent[], item: number) =>
    ofType(logged, 'model.attempted').filter((e) => e.callId !== undefined && e.item === item);

  it('stop() while a child’s start is in flight: interrupt, kill at 30 s, aborted attempt, one close, nothing after run.stopped', async () => {
    vi.useFakeTimers();
    const { agent, fake, logged, timeline } = childInFlight({
      gate: 'manual',
      turns: [answer('never')],
      interrupts: [{ confirmMs: 'never' }],
    });
    const run = agent.run({ input: 'x', model: exact() });
    const reader = reading(run);
    await vi.advanceTimersByTimeAsync(0);
    expect(fake.callsOf('start')).toHaveLength(2);
    const settled = run.stop();
    expect(fake.callsOf('interrupt').map((c) => c.session)).toEqual([0, 1]);
    await vi.advanceTimersByTimeAsync(29_999);
    expect(fake.callsOf('kill')).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    await reader.done;
    await settled;
    expect(fake.callsOf('kill')).toEqual([{ type: 'kill', session: 1 }]);
    expect(ids(logged)).toHaveLength(1);
    expect(ofItem(logged, 0)).toEqual([
      expect.objectContaining({
        outcome: 'error',
        error: expect.objectContaining({ kind: 'aborted' }) as unknown,
      }),
    ]);
    expect(fake.callsOf('close').filter((c) => c.session === 1)).toHaveLength(1);
    expect(timeline.indexOf('fake-a:kill#1')).toBeLessThan(timeline.indexOf('run.stopped'));
    // An aborted child reaches no parent.
    expect(ofType(logged, 'message.sent')).toHaveLength(0);
    expect(final(reader.events)).toMatchObject({ type: 'error', kind: 'aborted' });
  });

  it('a child acknowledged during the wait logs session.created, turn.started, then turn.finished aborted, then run.stopped', async () => {
    vi.useFakeTimers();
    const { agent, fake, logged, timeline } = childInFlight({
      gate: 'manual',
      turns: [answer('late')],
      interrupts: [{ confirmMs: 'never' }, { confirmMs: 0 }],
    });
    const run = agent.run({ input: 'x', model: exact() });
    const reader = reading(run);
    await vi.advanceTimersByTimeAsync(0);
    void run.stop();
    fake.release(1);
    await vi.advanceTimersByTimeAsync(0);
    await reader.done;
    const child = ids(logged)[1];
    expect(ofSession(logged, child).map((e) => e.type)).toEqual([
      'session.created',
      'model.attempted',
      'turn.started',
      'turn.finished',
    ]);
    expect(ofType(logged, 'turn.finished').find((e) => e.sessionId === child)).toMatchObject({
      outcome: 'aborted',
    });
    expect(timeline.lastIndexOf('turn.finished')).toBeLessThan(timeline.indexOf('run.stopped'));
    // Interrupted at the stop, before its acknowledgement, and again at it (D27).
    expect(fake.callsOf('interrupt').filter((c) => c.session === 1)).toHaveLength(2);
    expect(fake.callsOf('kill')).toHaveLength(0);
  });

  it('a stop issued while a child’s start() runs interrupts that attempt as soon as start() returns', async () => {
    const handle: { run?: Run } = {};
    const { agent, fake, logged } = childInFlight({
      gate: 'manual',
      turns: [answer('never')],
      onStart: () => void handle.run!.stop({ timeoutMs: 1000 }),
    });
    const run = agent.run({ input: 'x', model: exact() });
    handle.run = run;
    const events = await collect(run);
    // The stop found no target for the attempt in flight: the interrupt after start() is its only one.
    expect(fake.callsOf('interrupt').map((c) => c.session)).toEqual([0, 1]);
    expect(fake.callsOf('kill')).toHaveLength(0);
    expect(ids(logged)).toHaveLength(1);
    expect(ofItem(logged, 0)).toEqual([
      expect.objectContaining({
        outcome: 'error',
        error: expect.objectContaining({ kind: 'aborted' }) as unknown,
      }),
    ]);
    expect(final(events)).toMatchObject({ type: 'error', kind: 'aborted' });
  });

  it('a stop issued inside the first child’s start() starts no later child of the same batch', async () => {
    const handle: { run?: Run } = {};
    const { agent, fake, logged } = fakeSetup({
      attempts: [
        {
          turns: [
            [
              create({ prompt: 'a', model: 'review' }, { prompt: 'b', model: 'review' }),
              { type: 'hold' },
            ],
          ],
        },
        {
          gate: 'manual',
          turns: [answer('never')],
          onStart: () => void handle.run!.stop({ timeoutMs: 1000 }),
        },
        { gate: 'manual', turns: [answer('never 2')] },
      ],
      config: { tools: [sessionTools] },
    });
    const run = agent.run({ input: 'x', model: exact() });
    handle.run = run;
    const events = await collect(run);
    // The stopped flag, checked before each cell: the top session and child 1 only (D27).
    expect(fake.callsOf('start').map((c) => c.session)).toEqual([0, 1]);
    expect(ids(logged)).toHaveLength(1);
    expect(ofItem(logged, 1)).toEqual([]);
    expect(final(events)).toMatchObject({ type: 'error', kind: 'aborted' });
  });

  it('a not-accepted message() answer that lands during the wait, for an idle target, makes no wake', async () => {
    let releaseAnswer!: () => void;
    const answerGate = new Promise<void>((resolve) => (releaseAnswer = resolve));
    let confirm!: () => void;
    const confirmGate = new Promise<void>((resolve) => (confirm = resolve));
    const { agent, fake, logged } = fakeSetup({
      attempts: [
        {
          turns: [
            [
              create({ prompt: 'child', model: 'review' }),
              {
                type: 'toolCall',
                name: 'session_message',
                args: () => ({ messages: [{ session_id: ids(logged)[1], text: 'hi' }] }),
              },
              { type: 'hold' },
            ],
          ],
          interrupts: [{ after: confirmGate }],
        },
        {
          // The child's turn ends only once the test releases it, after the message() call reached it mid-turn.
          turns: [[{ type: 'builtinToolCall' }, { type: 'hold' }, ...answer('child')]],
          messages: [{ accepted: false, after: answerGate }],
        },
      ],
      config: { tools: [sessionTools] },
    });
    const child = () => ids(logged)[1];
    const run = agent.run({ input: 'x', model: exact() });
    const { done, events } = reading(run);
    const wait = { timeout: 5000, interval: 5 };
    await vi.waitFor(() => {
      expect(fake.callsOf('message').filter((c) => c.session === 1)).toHaveLength(1);
    }, wait);
    fake.release(1);
    // The child is idle, its message() answer held until after stop().
    await vi.waitFor(() => {
      expect(ofType(logged, 'turn.finished')).toHaveLength(1);
    }, wait);
    expect(ofType(logged, 'turn.finished').map((e) => e.sessionId)).toEqual([child()]);
    expect(ofType(logged, 'run.stopped')).toHaveLength(0);
    const settled = run.stop();
    await flush();
    releaseAnswer();
    await flush();
    // The answer is processed while the top session's confirmation is held, before the run has stopped.
    expect(ofType(logged, 'run.stopped')).toHaveLength(0);
    expect(fake.callsOf('turn')).toHaveLength(0);
    confirm();
    await done;
    await settled;
    expect(fake.callsOf('message').filter((c) => c.session === 1)).toHaveLength(1);
    expect(fake.callsOf('turn')).toHaveLength(0);
    expect(ofSession(logged, child()).filter((e) => e.type === 'turn.started')).toHaveLength(1);
    expect(ofType(logged, 'message.delivered')).toHaveLength(0);
    expect(final(events)).toMatchObject({ type: 'error', kind: 'aborted' });
  });

  it('a child whose aborted turn plays a vendor turn end during the wait reports to no one', async () => {
    const { agent, logged } = fakeSetup({
      attempts: [
        { turns: [[create({ prompt: 'child', model: 'review' }), { type: 'hold' }]] },
        {
          turns: [[{ type: 'builtinToolCall' }, { type: 'hold' }]],
          interrupts: [
            { steps: [{ type: 'turnEnd', text: 'vendor turn', continues: true }], confirmMs: 20 },
            // The vendor turn's own interrupt: the last entry repeats, so it plays no further turn end.
            { confirmMs: 0 },
          ],
        },
      ],
      config: { tools: [sessionTools] },
    });
    const child = () => ids(logged)[1];
    const { done, events } = await stopWhen(
      agent.run({ input: 'x', model: exact() }),
      () => ofType(logged, 'turn.started').some((e) => e.sessionId === child()),
      (r) => r.stop(),
    );
    await done;
    const turns = ofType(logged, 'turn.started').filter((e) => e.sessionId === child());
    expect(turns.map((t) => t.vendor === true)).toEqual([false, true]);
    expect(ofType(logged, 'message.sent')).toHaveLength(0);
    expect(final(events)).toMatchObject({ type: 'error', kind: 'aborted' });
  });

  it('a session stopped with a refused message waiting gets no turn(); only a continue wakes it, with the message', async () => {
    const dir = join(scratch, 'woken');
    const script = (attempts: FakeAttempt[]) =>
      fakeSetup({ attempts, config: { tools: [sessionTools], eventLog: [eventLogDir(dir)] } });
    const first = script([
      {
        turns: [
          [
            create({ prompt: 'child', model: 'review' }),
            {
              type: 'toolCall',
              name: 'session_message',
              args: () => ({ messages: [{ session_id: ids(first.logged)[1], text: 'wait' }] }),
            },
            { type: 'hold' },
          ],
        ],
      },
      {
        messages: [{ accepted: false }],
        turns: [[{ type: 'builtinToolCall' }, { type: 'hold' }]],
      },
    ]);
    const run = first.agent.run({ input: 'x', model: exact(), runId: 'woken' });
    const r = await stopWhen(
      run,
      () => first.fake.callsOf('message').length === 1,
      async (x) => {
        await flush();
        await x.stop();
      },
    );
    await r.done;
    await r.settled;
    expect(first.fake.callsOf('turn')).toHaveLength(0);
    expect(final(r.events)).toMatchObject({ type: 'error', kind: 'aborted' });
    const [top, child] = ids(first.logged);
    const again = script([oneShot('top'), oneShot('child read it')]);
    await collect(again.agent.run({ input: 'y', model: exact(), runId: 'woken' }));
    expect(again.fake.callsOf('start')[1]).toMatchObject({
      input: messageText(top!, 'wait'),
      spec: { resumeId: 'fake-a-s1' },
    });
    void child;
  });
});

describe('what stop() and kill() resolve', () => {
  it.each([
    ['stop', (run: Run) => run.stop({ timeoutMs: 50 })],
    ['kill', (run: Run) => run.kill()],
  ] as const)(
    '%s() resolves undefined once the run has ended; the final event is the stream’s last, run.stopped the log’s',
    async (how, call) => {
      const { agent, logged } = fakeSetup({ attempts: [holding()] });
      const run = agent.run({ input: 'x', model: exact(), runId: `resolve-${how}` });
      const reader = reading(run);
      await waitFor(() => ofType(logged, 'turn.started').length === 1, 'the turn');
      await expect(call(run)).resolves.toBeUndefined();
      await reader.done;
      expect(final(reader.events)).toMatchObject({
        type: 'error',
        kind: 'aborted',
        message: `run resolve-${how} ${how === 'stop' ? 'stopped' : 'killed'}`,
      });
      // The final event is streamed, never logged: the log ends at run.stopped.
      expect(logged.at(-1)).toMatchObject({ type: 'run.stopped' });
    },
  );
});

describe('what a stopped and a killed turn log (D17)', () => {
  const spend = {
    usage: { input: 700, cached: 40, output: 9 },
    cost: { usd: 0.0125, source: 'estimated' },
  } as const;

  it('a stopped turn its harness ends in an error logs the usage and the cost that error carries', async () => {
    const { agent, logged } = fakeSetup({
      attempts: [
        holding({ interrupts: [{ steps: [{ type: 'error', kind: 'aborted', ...spend }] }] }),
      ],
    });
    const r = await stopWhen(
      agent.run({ input: 'x', model: exact() }),
      () => ofType(logged, 'turn.started').length === 1,
      (run) => run.stop(),
    );
    await r.done;
    await r.settled;
    expect(ofType(logged, 'turn.finished')).toEqual([
      expect.objectContaining({ outcome: 'aborted', ...spend }),
    ]);
    expect(ofType(logged, 'run.stopped')).toMatchObject([{ outcome: 'stopped' }]);
  });

  it('a killed turn logs zero usage and an unknown cost, whatever the error its harness ends it with carries', async () => {
    const { agent, fake, logged } = fakeSetup({ attempts: [holding({ killSpend: spend })] });
    const r = await stopWhen(
      agent.run({ input: 'x', model: exact() }),
      () => ofType(logged, 'turn.started').length === 1,
      (run) => run.kill(),
    );
    await r.done;
    await r.settled;
    expect(fake.callsOf('kill')).toHaveLength(1);
    expect(ofType(logged, 'turn.finished')).toEqual([
      expect.objectContaining({
        outcome: 'aborted',
        usage: { input: 0, cached: 0, output: 0 },
        cost: { source: 'unknown' },
      }),
    ]);
    expect(ofType(logged, 'run.stopped')).toMatchObject([{ outcome: 'killed' }]);
  });
});

describe('the core assigns aborted (D6)', () => {
  /** A top session creating a child that is mid-turn when the run is stopped by `how`. */
  async function stoppedChild(child: FakeAttempt, how: (run: Run) => Promise<void>) {
    const setup = fakeSetup({
      attempts: [
        { turns: [[create({ prompt: 'child', model: 'review' }), { type: 'hold' }]] },
        child,
      ],
      config: { tools: [sessionTools] },
    });
    const run = setup.agent.run({ input: 'x', model: exact() });
    const r = await stopWhen(run, () => ofType(setup.logged, 'turn.started').length === 2, how);
    await r.done;
    await r.settled;
    const childId = ids(setup.logged)[1];
    return {
      ...setup,
      events: r.events,
      childEnd: ofType(setup.logged, 'turn.finished').find((e) => e.sessionId === childId),
    };
  }

  const midTurn = (extra: Partial<FakeAttempt>): FakeAttempt => ({
    turns: [[{ type: 'builtinToolCall' }, { type: 'hold' }]],
    ...extra,
  });

  for (const end of ['transient', 'invalid', 'normal'] as const) {
    it(`a turn that ends ${end} after interrupt() is logged aborted, with no second attempt and nothing to its creator`, async () => {
      const { childEnd, fake, logged } = await stoppedChild(
        midTurn({ interrupts: [{ end }] }),
        (run) => run.stop(),
      );
      expect(childEnd).toMatchObject({ outcome: 'aborted' });
      expect(childEnd).not.toHaveProperty('error');
      expect(fake.callsOf('start')).toHaveLength(2);
      expect(ofType(logged, 'message.sent')).toHaveLength(0);
    });
  }

  it('a turn that ends transient after kill() is logged aborted', async () => {
    const { childEnd, fake } = await stoppedChild(
      midTurn({ interrupts: [{ confirmMs: 'never' }], killEnd: 'transient' }),
      (run) => run.kill(),
    );
    expect(childEnd).toMatchObject({ outcome: 'aborted' });
    expect(fake.callsOf('interrupt')).toHaveLength(0);
    expect(fake.callsOf('kill').length).toBeGreaterThanOrEqual(1);
  });

  it('control: with no interrupt() or kill(), a turn that ends transient after output is logged transient with a retry marker, then retried at its delay (D29 S5)', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    // No jitter: the first delay is RETRY_DELAYS_MS[0].
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    const { agent, fake, logged } = fakeSetup({
      attempts: [
        {
          turns: [
            [
              { type: 'text', delta: 'a' },
              { type: 'error', kind: 'transient' },
            ],
          ],
        },
        oneShot('resumed'),
      ],
    });
    const { events, done } = reading(agent.run({ input: 'x', model: exact() }));
    await vi.advanceTimersByTimeAsync(0);
    expect(ofType(logged, 'turn.finished')).toEqual([
      expect.objectContaining({
        outcome: 'error',
        error: expect.objectContaining({ kind: 'transient' }) as unknown,
        retry: { n: 1, delayMs: RETRY_DELAYS_MS[0] },
      }),
    ]);
    await vi.advanceTimersByTimeAsync(RETRY_DELAYS_MS[0]! - 1);
    expect(fake.callsOf('start')).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    const sessionId = ofType(logged, 'session.created')[0]!.sessionId;
    expect(fake.callsOf('start')[1]).toMatchObject({
      spec: { resumeId: sessionId },
      input: RETRY_NOTE,
    });
    await done;
    expect(ofType(logged, 'turn.finished').map((e) => e.outcome)).toEqual(['error', 'done']);
    expect(final(events)).toMatchObject({ type: 'done', text: 'resumed' });
  });

  it('after run.stop() with steps left, a vendor-started turn during the wait gets a second interrupt(); both aborted, one run.stopped', async () => {
    const { agent, fake, logged } = fakeSetup({
      attempts: [
        holding({
          interrupts: [
            { steps: [{ type: 'turnEnd', text: 'queued', continues: true }], confirmMs: 'never' },
            { confirmMs: 0 },
          ],
        }),
      ],
    });
    const run = agent.run({ input: 'x', model: exact() });
    const r = await stopWhen(
      run,
      () => ofType(logged, 'turn.started').length === 1,
      (x) => x.stop(),
    );
    await r.done;
    expect(fake.callsOf('interrupt')).toHaveLength(2);
    expect(ofType(logged, 'turn.finished').map((e) => e.outcome)).toEqual(['aborted', 'aborted']);
    expect(ofType(logged, 'turn.started').map((e) => e.vendor === true)).toEqual([false, true]);
    expect(ofType(logged, 'run.stopped')).toEqual([
      expect.objectContaining({ outcome: 'stopped' }),
    ]);
  });
});

describe('close() (D20)', () => {
  for (const how of ['stop', 'kill'] as const) {
    it(`after ${how}() of a run whose sessions all had output: one close() per session object, after run.stopped`, async () => {
      const { agent, fake, logged, timeline } = fakeSetup({
        attempts: [
          { turns: [[create({ prompt: 'child', model: 'review' }), { type: 'hold' }]] },
          midTurnChild(),
        ],
        config: { tools: [sessionTools] },
      });
      const run = agent.run({ input: 'x', model: exact() });
      const r = await stopWhen(
        run,
        () => ofType(logged, 'turn.started').length === 2,
        (x) => (how === 'stop' ? x.stop() : x.kill()),
      );
      await r.done;
      expect(
        fake
          .callsOf('close')
          .map((c) => c.session)
          .sort(),
      ).toEqual([0, 1]);
      const stopped = timeline.indexOf('run.stopped');
      expect(timeline.indexOf('fake-a:close#0')).toBeGreaterThan(stopped);
      expect(timeline.indexOf('fake-a:close#1')).toBeGreaterThan(stopped);
      expect(ofType(logged, 'run.stopped')).toEqual([
        expect.objectContaining({ outcome: `${how === 'stop' ? 'stopped' : 'killed'}` }),
      ]);
    });
  }

  it('the final event waits for a close() pushed while finish() waits: the killed attempt’s, after run.stopped', async () => {
    vi.useFakeTimers();
    const { agent, fake, timeline, logged } = fakeSetup({
      attempts: [
        {
          turns: [
            [
              create({ prompt: 'one', model: 'review' }, { prompt: 'two', model: 'review' }),
              { type: 'delay', ms: 60_000 },
            ],
          ],
        },
        {
          gate: 'manual',
          turns: [answer('never')],
          interrupts: [{ confirmMs: 'never' }],
          close: { delayMs: 5_000 },
        },
        oneShot('never started'),
      ],
      config: { tools: [sessionTools], maxSteps: 2 },
    });
    const reader = reading(agent.run({ input: 'x', model: exact() }));
    await vi.advanceTimersByTimeAsync(30_000);
    expect(ofType(logged, 'run.stopped')).toHaveLength(1);
    // The child's attempt was killed before output: its close() comes from its own loop, after run.stopped,
    // so after finish() began to wait on the closes it already held.
    expect(timeline.indexOf('fake-a:close#1')).toBeGreaterThan(timeline.indexOf('run.stopped'));
    await vi.advanceTimersByTimeAsync(4_999);
    expect(reader.events.some((e) => e.type === 'error')).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await reader.done;
    expect(final(reader.events)).toMatchObject({ type: 'error', kind: 'max_steps' });
    expect(fake.callsOf('close').filter((c) => c.session === 1)).toHaveLength(1);
  });
});

/** A child mid-turn after output, holding until stopped; its interrupt confirms at once. */
function midTurnChild(): FakeAttempt {
  return { turns: [[{ type: 'builtinToolCall' }, { type: 'hold' }]] };
}

describe('the stopping routine is one (D27)', () => {
  /** The never-confirming vendor turn: the cap stops it at maxSteps 1, stop() at the test's call. */
  const neverConfirms = (): FakeAttempt => ({
    turns: [
      [
        { type: 'text', delta: 'one' },
        { type: 'turnEnd', text: 'one', continues: true },
        { type: 'delay', ms: 120_000 },
      ],
    ],
    interrupts: [{ confirmMs: 'never' }],
  });

  const sequence = (timeline: readonly string[]): string[] =>
    timeline.filter((t) =>
      ['fake-a:interrupt#0', 'fake-a:kill#0', 'turn.finished', 'run.stopped'].includes(t),
    );

  it('run.stop() and the step cap log the same sequence on the same never-confirming fake', async () => {
    vi.useFakeTimers();
    const cap = fakeSetup({ attempts: [neverConfirms()], config: { maxSteps: 1 } });
    const capRead = reading(cap.agent.run({ input: 'x', model: exact() }));
    await vi.advanceTimersByTimeAsync(0);
    expect(cap.fake.callsOf('interrupt')).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(29_999);
    expect(cap.fake.callsOf('kill')).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    await capRead.done;

    const stop = fakeSetup({ attempts: [neverConfirms()] });
    const run = stop.agent.run({ input: 'x', model: exact() });
    const stopRead = reading(run);
    await vi.advanceTimersByTimeAsync(0);
    void run.stop();
    expect(stop.fake.callsOf('interrupt')).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(29_999);
    expect(stop.fake.callsOf('kill')).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    await stopRead.done;

    const expected = [
      'turn.finished',
      'fake-a:interrupt#0',
      'fake-a:kill#0',
      'turn.finished',
      'run.stopped',
    ];
    expect(sequence(cap.timeline)).toEqual(expected);
    expect(sequence(stop.timeline)).toEqual(expected);
    expect(ofType(cap.logged, 'turn.finished').at(-1)).toMatchObject({ outcome: 'aborted' });
    expect(ofType(stop.logged, 'turn.finished').at(-1)).toMatchObject({ outcome: 'aborted' });
  });

  it('run.kill() during the cap’s 30 s wait kills at once: one run.stopped error, error max_steps', async () => {
    vi.useFakeTimers();
    const { agent, fake, logged } = fakeSetup({
      attempts: [neverConfirms()],
      config: { maxSteps: 1 },
    });
    const run = agent.run({ input: 'x', model: exact() });
    const r = reading(run);
    await vi.advanceTimersByTimeAsync(0);
    expect(fake.callsOf('interrupt')).toHaveLength(1);
    const killed = run.kill();
    expect(fake.callsOf('kill')).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(0);
    await r.done;
    await killed;
    expect(ofType(logged, 'run.stopped')).toEqual([expect.objectContaining({ outcome: 'error' })]);
    expect(final(r.events)).toMatchObject({ type: 'error', kind: 'max_steps' });
  });

  it('run.stop({ timeoutMs: 50 }) during the cap’s wait leaves the kill at 30 s, not 50 ms', async () => {
    vi.useFakeTimers();
    const { agent, fake, logged } = fakeSetup({
      attempts: [neverConfirms()],
      config: { maxSteps: 1 },
    });
    const run = agent.run({ input: 'x', model: exact() });
    const r = reading(run);
    await vi.advanceTimersByTimeAsync(0);
    const stopped = run.stop({ timeoutMs: 50 });
    await vi.advanceTimersByTimeAsync(50);
    expect(fake.callsOf('kill')).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(29_950);
    expect(fake.callsOf('kill')).toHaveLength(1);
    await r.done;
    await stopped;
    expect(ofType(logged, 'run.stopped')).toEqual([expect.objectContaining({ outcome: 'error' })]);
    expect(final(r.events)).toMatchObject({ type: 'error', kind: 'max_steps' });
  });

  it('a stop() and a kill() after run.stopped done, with a late close() pending, change nothing and settle once the final event is produced', async () => {
    let releaseClose!: () => void;
    const closeGate = new Promise<void>((resolve) => (releaseClose = resolve));
    const { agent, fake, logged } = fakeSetup({
      attempts: [{ ...oneShot('x'), close: { after: closeGate } }],
    });
    const run = agent.run({ input: 'x', model: exact() });
    const r = reading(run);
    await waitFor(() => ofType(logged, 'run.stopped').length === 1, 'run.stopped');
    expect(fake.callsOf('close')).toHaveLength(1);
    const before = fake.calls.length;
    let stopSettled = false;
    let killSettled = false;
    let rejected = false;
    const stopping = run.stop().then(
      () => (stopSettled = true),
      () => (rejected = true),
    );
    const killing = run.kill().then(
      () => (killSettled = true),
      () => (rejected = true),
    );
    await flush();
    // The close() is held: neither call settles before it does.
    expect([stopSettled, killSettled]).toEqual([false, false]);
    expect(fake.calls.slice(before)).toEqual([]);
    releaseClose();
    // Both settle once the final event is produced: one turn of the loop after it, not later.
    await r.done;
    await flush();
    expect([stopSettled, killSettled, rejected]).toEqual([true, true, false]);
    await Promise.all([stopping, killing]);
    expect(fake.calls.slice(before)).toEqual([]);
    expect(final(r.events)).toMatchObject({ type: 'done' });
    expect(ofType(logged, 'run.stopped')).toEqual([expect.objectContaining({ outcome: 'done' })]);
  });
});

describe('late tool results (D7)', () => {
  /** A handler that ignores its signal and resolves when the test says. */
  function slowTool() {
    let resolve: (value: string) => void = () => undefined;
    const tool = defineTool({
      name: 'slow',
      description: 'slow',
      input: { type: 'object' },
      handler: () =>
        new Promise<string>((_resolve) => {
          resolve = _resolve;
        }),
    });
    return { tool, resolve: (value: string) => resolve(value) };
  }

  /** A run stopped on a slow tool call; its close() is held until the test calls `releaseClose()`. */
  async function stoppedOnCall(dir: string, runId: string) {
    const slow = slowTool();
    let releaseClose!: () => void;
    const closeGate = new Promise<void>((resolve) => (releaseClose = resolve));
    const setup = fakeSetup({
      attempts: [
        {
          turns: [[{ type: 'toolCall', name: 'slow', args: {} }]],
          close: { after: closeGate },
        },
      ],
      config: { tools: [slow.tool], eventLog: [eventLogDir(dir)] },
    });
    const run = setup.agent.run({ input: 'x', model: exact(), runId });
    const r = await stopWhen(
      run,
      () => ofType(setup.logged, 'tool.calling').length === 1,
      (x) => x.stop(),
    );
    const file = join(dir, runId, 'events.jsonl');
    return { ...setup, ...slow, r, file, releaseClose };
  }

  it('a handler settling after its turn.finished and before the final event adds no tool.called, on disk or to onEvent', async () => {
    const dir = join(scratch, 'late1');
    const { r, file, resolve, logged, releaseClose } = await stoppedOnCall(dir, 'late1');
    await waitFor(() => ofType(logged, 'run.stopped').length === 1, 'run.stopped');
    expect(r.events.some((e) => e.type === 'error')).toBe(false);
    const bytes = readFileSync(file);
    resolve('late');
    await flush();
    expect(readFileSync(file)).toEqual(bytes);
    expect(ofType(logged, 'tool.called')).toHaveLength(0);
    expect(ofType(logged, 'turn.finished')).toEqual([
      expect.objectContaining({ outcome: 'aborted' }),
    ]);
    // The final event waits for the held close().
    expect(r.events.some((e) => e.type === 'error')).toBe(false);
    releaseClose();
    await r.done;
    expect(final(r.events)).toMatchObject({ type: 'error', kind: 'aborted' });
  });

  it('a handler settling after the final event appends no line and reaches no onEvent', async () => {
    const dir = join(scratch, 'late2');
    const { r, file, resolve, logged, releaseClose } = await stoppedOnCall(dir, 'late2');
    releaseClose();
    await r.done;
    expect(existsSync(file)).toBe(true);
    const bytes = readFileSync(file);
    const count = logged.length;
    resolve('very late');
    await flush();
    expect(readFileSync(file)).toEqual(bytes);
    expect(logged).toHaveLength(count);
  });

  it('a handler that calls task_create with its context after the final event logs no task.created', async () => {
    const taskCreate = taskTools.tools.find((tool) => tool.name === 'task_create')!;
    let releaseLate!: () => void;
    const late = new Promise<void>((resolve) => (releaseLate = resolve));
    let created: unknown;
    const composite = defineTool({
      name: 'slow',
      description: 'slow',
      input: { type: 'object' },
      handler: async (_args, context) => {
        await late;
        created = await taskCreate.handler({ tasks: [{ title: 'late' }] }, context);
        return 'late';
      },
    });
    const dir = join(scratch, 'late3');
    const setup = fakeSetup({
      attempts: [{ turns: [[{ type: 'toolCall', name: 'slow', args: {} }]] }],
      config: { tools: [composite], eventLog: [eventLogDir(dir)] },
    });
    const r = await stopWhen(
      setup.agent.run({ input: 'x', model: exact(), runId: 'late3' }),
      () => ofType(setup.logged, 'tool.calling').length === 1,
      (x) => x.stop(),
    );
    await r.done;
    const file = join(dir, 'late3', 'events.jsonl');
    const bytes = readFileSync(file);
    const count = setup.logged.length;
    releaseLate();
    await vi.waitFor(() => expect(created).toBeDefined());
    await flush();
    expect(readFileSync(file)).toEqual(bytes);
    expect(setup.logged).toHaveLength(count);
    expect(ofType(setup.logged, 'task.created')).toHaveLength(0);
  });
});
