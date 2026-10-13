// The `transient` retry (D29 S5): after the acknowledgement, and on the last cell left before it. Fake timers only;
// every wait is a timer the test advances, never the wall clock.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Run } from '../../src/agent.js';
import { resetBreaker, trip } from '../../src/breaker.js';
import { RETRY_NOTE } from '../../src/declarations/defaults.js';
import { errorSentence } from '../../src/errors.js';
import type { LogEvent } from '../../src/events.js';
import { apply, emptyState, onEvent } from '../../src/log.js';
import { messageText } from '../../src/messages.js';
import { fakeDeclaration } from '../../src/testing/harness.js';
import { answer, oneShot, type FakeAttempt, type FakeStep } from '../../src/testing/script.js';
import { sessionTools } from '../../src/tools/presets.js';
import { exact, fakeSetup, final, ofType, parsed, reading } from '../fake/agent.js';

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
});
afterEach(() => {
  resetBreaker();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const at = async (ms: number): Promise<void> => {
  await vi.advanceTimersByTimeAsync(ms);
};
const random = (...values: number[]): void => {
  const spy = vi.spyOn(Math, 'random');
  for (const value of values) spy.mockReturnValueOnce(value);
  spy.mockReturnValue(0.5);
};

const transient = (extra: Partial<Extract<FakeStep, { type: 'error' }>> = {}): FakeStep => ({
  type: 'error',
  kind: 'transient',
  message: 'cut',
  ...extra,
});

/** An attempt acknowledged at once that fails `transient`, after `text` or before any. */
const cutOff = (afterText: boolean, extra: Partial<FakeAttempt> = {}): FakeAttempt => ({
  turns: [
    afterText
      ? [{ type: 'text', delta: 'partial' }, transient()]
      : [{ type: 'acknowledged' }, transient()],
  ],
  ...extra,
});

const retryFinished = (logged: readonly LogEvent[]) =>
  ofType(logged, 'turn.finished').filter((event) => event.retry !== undefined);

describe('a transient failure after the acknowledgement (D29 S5)', () => {
  for (const afterText of [true, false]) {
    it(`is retried once the failed session's close() has settled, ${afterText ? 'after text' : 'before any text'}`, async () => {
      random(0.5);
      const { agent, fake, logged } = fakeSetup({
        attempts: [cutOff(afterText, { close: { delayMs: 30 } }), oneShot('resumed')],
      });
      const run = agent.run({ input: 'x', model: exact() });
      const { events, done } = reading(run);
      await at(0);
      const [marked] = retryFinished(logged);
      expect(marked).toMatchObject({ outcome: 'error', error: { kind: 'transient' } });
      expect(marked!.retry!.n).toBe(1);
      expect(marked!.retry!.delayMs).toBeGreaterThanOrEqual(4000);
      expect(marked!.retry!.delayMs).toBeLessThanOrEqual(6000);
      // The close settles at 30 ms; the delay runs after it.
      await at(29 + marked!.retry!.delayMs);
      expect(fake.callsOf('start')).toHaveLength(1);
      await at(1);
      const starts = fake.callsOf('start');
      expect(starts).toHaveLength(2);
      const sessionId = ofType(logged, 'session.created')[0]!.sessionId;
      expect(starts[1]).toMatchObject({ spec: { resumeId: sessionId }, input: RETRY_NOTE });
      await done;
      expect(final(events)).toMatchObject({ type: 'done', text: 'resumed' });
      expect(ofType(logged, 'session.created')).toHaveLength(1);
      expect(ofType(logged, 'turn.finished').at(-1)).toMatchObject({ outcome: 'done' });
    });
  }

  it('honours retryAfterMs up to RETRY_AFTER_MAX_MS, never below the schedule', async () => {
    for (const [retryAfterMs, expected] of [
      [90_000, 90_000],
      [300_000, 120_000],
      [1000, 5000],
    ] as const) {
      random(0.5);
      const { agent, logged } = fakeSetup({
        attempts: [
          { turns: [[{ type: 'acknowledged' }, transient({ retryAfterMs })]] },
          oneShot('ok'),
        ],
      });
      const { done } = reading(agent.run({ input: 'x', model: exact() }));
      await at(0);
      expect(retryFinished(logged)[0]?.retry?.delayMs).toBe(expected);
      await at(expected);
      await done;
      resetBreaker();
    }
  });

  it('gives four failures the jittered schedule, the fourth unmarked with retries 3 and the session error', async () => {
    random(0, 0.5, 0.9999);
    const top: FakeAttempt = {
      turns: [[create({ prompt: 'child', model: 'review' }), ...answer('top')], answer('woken')],
    };
    const { agent, fake, logged } = fakeSetup({
      attempts: [top, cutOff(true), cutOff(false), cutOff(true), cutOff(false)],
      config: { tools: [sessionTools] },
    });
    const { events, done } = reading(agent.run({ input: 'x', model: exact() }));
    await at(200_000);
    await done;
    const child = childId(logged);
    const finished = ofType(logged, 'turn.finished').filter((e) => e.sessionId === child);
    expect(finished).toHaveLength(4);
    const delays = finished.slice(0, 3).map((event) => event.retry!.delayMs);
    expect(finished.slice(0, 3).map((event) => event.retry!.n)).toEqual([1, 2, 3]);
    expect(delays[0]).toBeGreaterThanOrEqual(4000);
    expect(delays[0]).toBeLessThanOrEqual(6000);
    expect(delays[1]).toBeGreaterThanOrEqual(16_000);
    expect(delays[1]).toBeLessThanOrEqual(24_000);
    expect(delays[2]).toBeGreaterThanOrEqual(48_000);
    expect(delays[2]).toBeLessThanOrEqual(72_000);
    expect(finished[3]).not.toHaveProperty('retry');
    expect(finished[3]!.error).toMatchObject({ kind: 'transient', retries: 3 });
    // Retries are starts on the child's own id; the failed turns report nothing, the last its sentence.
    expect(
      fake
        .callsOf('start')
        .slice(2)
        .map((call) => call.spec.resumeId),
    ).toEqual([child, child, child]);
    const reports = ofType(logged, 'message.sent').filter((event) => event.from === child);
    expect(reports.map((event) => event.text)).toEqual([
      errorSentence(child, { kind: 'transient', message: 'cut', retries: 3 }),
    ]);
    expect(reports[0]!.text).toContain('after 3 retries');
    expect(final(events)).toMatchObject({ type: 'done' });
  });

  it('carries a message sent during the delay after RETRY_NOTE, delivered at the acknowledgement with one step and no other start; the creator gets the retried report alone', async () => {
    random(0.5);
    let child = '';
    const top: FakeAttempt = {
      turns: [
        [
          create({ prompt: 'child', model: 'review' }),
          { type: 'delay', ms: 100 },
          message(() => child, 'note'),
          { type: 'toolCall', name: 'session_read', args: () => ({ session_ids: [child] }) },
          ...answer('top'),
        ],
        answer('woken'),
      ],
    };
    const failing: FakeAttempt = {
      gate: { delayMs: 10 },
      turns: [[{ type: 'text', delta: 'p' }, { type: 'delay', ms: 50 }, transient()]],
    };
    const { agent, fake, logged } = fakeSetup({
      attempts: [top, failing, oneShot('child done')],
      config: { tools: [sessionTools] },
    });
    const { events, done } = reading(agent.run({ input: 'x', model: exact() }));
    await at(20);
    child = childId(logged);
    await at(200);
    // During the delay: running with its note, the top session idle, the run not stopped.
    const read = fake.toolResults.find((result) => result.name === 'session_read')!;
    const row = (parsed(read.result.text)['sessions'] as Record<string, unknown>[])[0];
    expect(row).toMatchObject({ session_id: child, status: 'running', note: 'retrying 1/3' });
    expect(ofType(logged, 'run.stopped')).toHaveLength(0);
    await at(6000);
    await done;
    const starts = fake.callsOf('start');
    expect(starts).toHaveLength(3);
    const top0 = ofType(logged, 'session.created')[0]!.sessionId;
    expect(starts[2]).toMatchObject({
      spec: { resumeId: child },
      input: [
        { type: 'text', text: RETRY_NOTE },
        { type: 'text', text: messageText(top0, 'note') },
      ],
    });
    const sent = ofType(logged, 'message.sent').find((event) => event.to === child)!;
    const retried = ofType(logged, 'turn.started').filter((e) => e.sessionId === child)[1]!;
    const delivered = logged.find(
      (event) => event.type === 'message.delivered' && event.messageId === sent.messageId,
    )!;
    expect(delivered.seq).toBe(retried.seq + 1);
    const reports = ofType(logged, 'message.sent').filter((event) => event.from === child);
    expect(reports.map((event) => event.text)).toEqual(['child done']);
    expect(final(events)).toMatchObject({ type: 'done' });
  });

  it('makes no start when the breaker skips the harness during the delay: harness.skipped{sessionId}, the session error of kind limit', async () => {
    random(0.5);
    const { agent, fake, logged } = fakeSetup({ attempts: [cutOff(true), oneShot('never')] });
    const { events, done } = reading(agent.run({ input: 'x', model: exact() }));
    await at(0);
    const until = new Date(Date.now() + 3_600_000).toISOString();
    trip('fake-a', 'subscription', until);
    await at(6000);
    await done;
    const sessionId = ofType(logged, 'session.created')[0]!.sessionId;
    expect(fake.callsOf('start')).toHaveLength(1);
    expect(ofType(logged, 'harness.skipped')).toEqual([
      expect.objectContaining({ harness: 'fake-a', sessionId, until }),
    ]);
    const state = replayed(logged);
    expect(state.terminal.get(sessionId)).toMatchObject({ kind: 'limit', resetsAt: until });
    expect(final(events)).toMatchObject({ type: 'error', kind: 'limit' });
  });

  for (const how of ['stop', 'kill'] as const) {
    it(`is cancelled by ${how}() during the delay: no start, model.attempted aborted with the session id, run.stopped before the delay ends, the session idle`, async () => {
      random(0.5);
      const { agent, fake, logged } = fakeSetup({ attempts: [cutOff(true), oneShot('never')] });
      const run = agent.run({ input: 'x', model: exact() });
      const { done } = reading(run);
      await at(100);
      void (how === 'stop' ? run.stop() : run.kill());
      await at(0);
      expect(ofType(logged, 'run.stopped')).toEqual([
        expect.objectContaining({ outcome: how === 'stop' ? 'stopped' : 'killed' }),
      ]);
      // The wait ended with the stop: its timer is cleared, not left to run out.
      expect(vi.getTimerCount()).toBe(0);
      await at(10_000);
      await done;
      expect(fake.callsOf('start')).toHaveLength(1);
      const sessionId = ofType(logged, 'session.created')[0]!.sessionId;
      expect(ofType(logged, 'model.attempted').at(-1)).toMatchObject({
        outcome: 'error',
        error: { kind: 'aborted' },
        sessionId,
      });
      const state = replayed(logged);
      expect(state.terminal.has(sessionId)).toBe(false);
      expect(state.retrying.size).toBe(0);
    });
  }

  it('replays a log cut after a retry-marked turn.finished as not error, and clears the pending retry at run.started{continued}', async () => {
    random(0.5);
    const { agent, logged } = fakeSetup({ attempts: [cutOff(true), oneShot('ok')] });
    const { done } = reading(agent.run({ input: 'x', model: exact() }));
    await at(0);
    const cut = logged.slice(0, logged.indexOf(retryFinished(logged)[0]!) + 1);
    const sessionId = ofType(logged, 'session.created')[0]!.sessionId;
    const state = replayed(cut);
    expect(state.terminal.has(sessionId)).toBe(false);
    expect(state.retrying.has(sessionId)).toBe(true);
    apply(state, { ...(cut[0] as LogEvent & { type: 'run.started' }), seq: state.lastSeq + 1 });
    expect(state.retrying.size).toBe(0);
    await at(6000);
    await done;
  });

  it('does not retry a limit', async () => {
    const { agent, fake, logged } = fakeSetup({
      attempts: [{ turns: [[{ type: 'acknowledged' }, { type: 'error', kind: 'limit' }]] }],
    });
    const { events, done } = reading(agent.run({ input: 'x', model: exact() }));
    await at(0);
    await done;
    expect(retryFinished(logged)).toHaveLength(0);
    expect(fake.callsOf('start')).toHaveLength(1);
    expect(final(events)).toMatchObject({ type: 'error', kind: 'limit' });
  });

  it('is not made with no step left: the run ends max_steps', async () => {
    random(0.5);
    const { agent, fake } = fakeSetup({
      attempts: [cutOff(true), oneShot('never')],
      config: { maxSteps: 1 },
    });
    const { events, done } = reading(agent.run({ input: 'x', model: exact() }));
    await at(10_000);
    await done;
    expect(fake.callsOf('start')).toHaveLength(1);
    expect(final(events)).toMatchObject({ type: 'error', kind: 'max_steps' });
  });

  for (const [maxSteps, made] of [
    [3, false],
    [4, true],
  ] as const) {
    it(`counts a retry carrying one queued message as two steps: with ${maxSteps - 2} left it is ${made ? '' : 'not '}made`, async () => {
      random(0.5);
      let child = '';
      const top: FakeAttempt = {
        turns: [
          [
            create({ prompt: 'child', model: 'review' }),
            { type: 'delay', ms: 100 },
            message(() => child, 'note'),
            ...answer('top'),
          ],
          answer('woken'),
        ],
      };
      const failing: FakeAttempt = {
        gate: { delayMs: 10 },
        turns: [[{ type: 'text', delta: 'p' }, { type: 'delay', ms: 50 }, transient()]],
      };
      const { agent, fake, logged } = fakeSetup({
        attempts: [top, failing, oneShot('child done')],
        config: { tools: [sessionTools], maxSteps },
      });
      const { events, done } = reading(agent.run({ input: 'x', model: exact() }));
      await at(20);
      child = childId(logged);
      await at(10_000);
      await done;
      expect(fake.callsOf('start')).toHaveLength(made ? 3 : 2);
      expect(final(events)).toMatchObject({ type: 'error', kind: 'max_steps' });
    });
  }
});

describe('a transient failure before the acknowledgement (D29 S5)', () => {
  const beforeAck: FakeAttempt = { turns: [[transient()]] };

  it('retries the last cell left, three model.attempted with retry, then fails the run transient with retries 3', async () => {
    random(0.5);
    const { agent, fake, logged } = fakeSetup({
      attempts: [beforeAck, beforeAck, beforeAck, beforeAck],
    });
    const { events, done } = reading(agent.run({ input: 'x', model: exact() }));
    await at(200_000);
    await done;
    const attempted = ofType(logged, 'model.attempted');
    expect(attempted).toHaveLength(4);
    expect(attempted.slice(0, 3).map((event) => event.retry?.n)).toEqual([1, 2, 3]);
    expect(attempted[3]).not.toHaveProperty('retry');
    expect(attempted[3]!.error).toMatchObject({ kind: 'transient', retries: 3 });
    for (const event of attempted) expect(event).not.toHaveProperty('sessionId');
    expect(fake.callsOf('start')).toHaveLength(4);
    expect(ofType(logged, 'session.created')).toHaveLength(0);
    expect(ofType(logged, 'run.stopped')[0]?.error).toMatchObject({
      kind: 'transient',
      retries: 3,
    });
    expect(final(events)).toMatchObject({ type: 'error', kind: 'transient' });
  });

  it('moves a two-cell category to its second cell at once, with no delay', async () => {
    const { agent, fakes, logged } = fakeSetup({
      harnesses: [
        { declaration: fakeDeclaration({ id: 'fake-a' }), attempts: [beforeAck] },
        { declaration: fakeDeclaration({ id: 'fake-b' }), attempts: [oneShot('b')] },
      ],
    });
    const { events, done } = reading(agent.run({ input: 'x', model: 'review' }));
    await at(0);
    await done;
    expect(fakes[1]!.callsOf('start')).toHaveLength(1);
    expect(ofType(logged, 'model.attempted')[0]).not.toHaveProperty('retry');
    expect(final(events)).toMatchObject({ type: 'done', text: 'b' });
  });

  it('never retries a resumed start: the session is error, "when its transcript was resumed"', async () => {
    // The whole exchange runs at 0 ms, so the child's id is scripted rather than read from the log.
    const child = 'child-1';
    const top: FakeAttempt = {
      turns: [
        [create({ prompt: 'child', model: 'review' }), ...answer('top')],
        // After the child's events have ended: the message must resume it.
        [{ type: 'delay', ms: 10 }, message(() => child, 'again'), ...answer('woken')],
        answer('told'),
      ],
    };
    const ending: FakeAttempt = {
      sessionId: child,
      turns: [[...answer('first'), { type: 'endEvents' }]],
    };
    const { agent, fake, logged } = fakeSetup({
      attempts: [top, ending, beforeAck, oneShot('never')],
      config: { tools: [sessionTools] },
    });
    const { events, done } = reading(agent.run({ input: 'x', model: exact() }));
    await at(200_000);
    await done;
    expect(fake.callsOf('start')).toHaveLength(3);
    const failed = ofType(logged, 'model.attempted').at(-1)!;
    expect(failed).toMatchObject({ outcome: 'error', sessionId: child });
    expect(failed).not.toHaveProperty('retry');
    const result = fake.toolResults.find((r) => r.name === 'session_message')!.result;
    expect(result).toEqual({
      ok: false,
      text: errorSentence(child, { kind: 'transient', message: 'cut' }),
    });
    expect(result.text).toContain('when its transcript was resumed');
    expect(final(events)).toMatchObject({ type: 'done' });
  });
});

describe('a stop that lands as the retry is marked, before its wait began (D29 S5)', () => {
  // The event sink runs inside the core's own logging call, so the stop is entered before the wait is.
  for (const how of ['stop', 'kill'] as const)
    for (const [where, attempt, marked] of [
      ['after the acknowledgement', cutOff(true), 'turn.finished'],
      ['before the acknowledgement', { turns: [[transient()]] }, 'model.attempted'],
    ] satisfies [string, FakeAttempt, 'turn.finished' | 'model.attempted'][])
      it(`${how}() on the retry-marked ${marked} ${where} leaves no timer and makes no start`, async () => {
        random(0.5);
        const handle: { run?: Run } = {};
        const { agent, fake, logged } = fakeSetup({
          attempts: [attempt, oneShot('never')],
          config: {
            eventLog: [
              onEvent((event) => {
                if (event.type === marked && event.retry !== undefined)
                  void (how === 'stop' ? handle.run!.stop() : handle.run!.kill());
              }),
            ],
          },
        });
        handle.run = agent.run({ input: 'x', model: exact() });
        // No timer is advanced: the run ends without its retry's delay.
        await reading(handle.run).done;
        expect(vi.getTimerCount()).toBe(0);
        expect(ofType(logged, 'run.stopped')).toEqual([
          expect.objectContaining({ outcome: how === 'stop' ? 'stopped' : 'killed' }),
        ]);
        expect(fake.callsOf('start')).toHaveLength(1);
        expect(logged.at(-1)!.type).toBe('run.stopped');
        // A stop waits for the session, so the cancelled retry is logged aborted before `run.stopped`; a kill made
        // inside the logging call has logged `run.stopped` by then, and the mark stays until the run is continued.
        const aborted = ofType(logged, 'model.attempted').filter(
          (event) => event.error?.kind === 'aborted',
        );
        expect(aborted).toHaveLength(how === 'stop' ? 1 : 0);
        expect(replayed(logged).retrying.size).toBe(
          how === 'stop' || marked === 'model.attempted' ? 0 : 1,
        );
      });
});

describe('what a harness reports for a turn its error cut off', () => {
  const spend = {
    usage: { input: 700, cached: 40, output: 9 },
    cost: { usd: 0.0125, source: 'estimated' },
  } as const;

  it('is logged on the retried turn.finished and counts in the run totals', async () => {
    random(0.5);
    const { agent, logged } = fakeSetup({
      attempts: [
        { turns: [[{ type: 'text', delta: 'partial' }, transient(spend)]] },
        oneShot('resumed'),
      ],
    });
    const { events, done } = reading(agent.run({ input: 'x', model: exact() }));
    await at(10_000);
    await done;
    const [cut, resumed] = ofType(logged, 'turn.finished');
    expect(cut).toMatchObject({ outcome: 'error', retry: { n: 1 }, ...spend });
    expect(resumed).toMatchObject({ outcome: 'done' });
    // The resumed turn's own 10/5 tokens and 0.01 USD, added to the cut-off turn's.
    const end = final(events);
    expect(end).toMatchObject({ type: 'done', usage: { input: 710, cached: 40, output: 14 } });
    expect(end).toMatchObject({ cost: { source: 'estimated' } });
    expect((end as { cost: { usd: number } }).cost.usd).toBeCloseTo(0.0225, 10);
  });

  it('is logged on the turn.finished of an error that is not retried', async () => {
    const { agent, logged } = fakeSetup({
      attempts: [
        { turns: [[{ type: 'acknowledged' }, { type: 'error', kind: 'invalid', ...spend }]] },
      ],
    });
    const { events, done } = reading(agent.run({ input: 'x', model: exact() }));
    await at(0);
    await done;
    expect(ofType(logged, 'turn.finished')).toMatchObject([{ outcome: 'error', ...spend }]);
    expect(final(events)).toMatchObject({ type: 'error', kind: 'invalid' });
  });

  it('usage alone keeps the cost unknown, and cost alone keeps the usage zero', async () => {
    random(0.5, 0.5);
    const { agent, logged } = fakeSetup({
      attempts: [
        { turns: [[{ type: 'acknowledged' }, transient({ usage: spend.usage })]] },
        { turns: [[{ type: 'acknowledged' }, transient({ cost: spend.cost })]] },
        oneShot('resumed'),
      ],
    });
    const { done } = reading(agent.run({ input: 'x', model: exact() }));
    await at(60_000);
    await done;
    const [first, second] = ofType(logged, 'turn.finished');
    expect(first).toMatchObject({ usage: spend.usage, cost: { source: 'unknown' } });
    expect(first!.cost).not.toHaveProperty('usd');
    expect(second).toMatchObject({ usage: { input: 0, cached: 0, output: 0 }, cost: spend.cost });
  });

  it('an error naming neither keeps zero usage and an unknown cost', async () => {
    random(0.5);
    const { agent, logged } = fakeSetup({ attempts: [cutOff(true), oneShot('resumed')] });
    const { done } = reading(agent.run({ input: 'x', model: exact() }));
    await at(10_000);
    await done;
    const [cut] = ofType(logged, 'turn.finished');
    expect(cut).toMatchObject({ usage: { input: 0, cached: 0, output: 0 } });
    expect(cut!.cost).toEqual({ source: 'unknown' });
  });
});

describe('a turn whose error says no request left (decision 22)', () => {
  const unsent = (extra: Partial<Extract<FakeStep, { type: 'error' }>> = {}): FakeStep =>
    transient({ sent: false, ...extra });

  it('is left out of the run total: the retried call’s total is the sum of the attempts that were sent', async () => {
    random(0.5);
    const { agent, logged } = fakeSetup({
      attempts: [{ turns: [[{ type: 'acknowledged' }, unsent()]] }, oneShot('resumed')],
    });
    const { events, done } = reading(agent.run({ input: 'x', model: exact() }));
    await at(10_000);
    await done;
    const [cut, resumed] = ofType(logged, 'turn.finished');
    expect(cut).toMatchObject({ outcome: 'error', retry: { n: 1 }, error: { sent: false } });
    expect(cut!.cost).toEqual({ source: 'unknown' });
    // The resumed turn's own 0.01 USD, alone.
    expect(final(events)).toMatchObject({ type: 'done', cost: resumed!.cost });
    expect(resumed!.cost).toEqual({ usd: 0.01, source: 'estimated' });
  });

  it('is left out on every retry, the last failure keeping the mark beside its retries', async () => {
    random(0.5, 0.5, 0.5);
    const failing = { turns: [[{ type: 'acknowledged' } as const, unsent()]] };
    const { agent, logged } = fakeSetup({ attempts: [failing, failing, failing, failing] });
    const { events, done } = reading(agent.run({ input: 'x', model: exact() }));
    await at(200_000);
    await done;
    expect(ofType(logged, 'turn.finished').map((turn) => turn.error)).toMatchObject([
      { sent: false },
      { sent: false },
      { sent: false },
      { sent: false, retries: 3 },
    ]);
    expect(final(events)).toMatchObject({ type: 'error', kind: 'transient' });
  });

  it('counts the cost such an error names all the same', async () => {
    random(0.5);
    const cost = { usd: 0.0125, source: 'estimated' } as const;
    const { agent } = fakeSetup({
      attempts: [{ turns: [[{ type: 'acknowledged' }, unsent({ cost })]] }, oneShot('resumed')],
    });
    const { events, done } = reading(agent.run({ input: 'x', model: exact() }));
    await at(10_000);
    await done;
    const end = final(events) as { cost: { usd: number; source: string } };
    expect(end.cost.source).toBe('estimated');
    expect(end.cost.usd).toBeCloseTo(0.0225, 10);
  });

  it('an error that names no cost and does not say so still makes the total unknown', async () => {
    random(0.5);
    const { agent } = fakeSetup({ attempts: [cutOff(false), oneShot('resumed')] });
    const { events, done } = reading(agent.run({ input: 'x', model: exact() }));
    await at(10_000);
    await done;
    expect(final(events)).toMatchObject({ type: 'done', cost: { source: 'unknown' } });
  });

  it('is replayed from the log: the turn’s state keeps the mark, and only that turn’s', async () => {
    random(0.5);
    const { agent, logged } = fakeSetup({
      attempts: [{ turns: [[{ type: 'acknowledged' }, unsent()]] }, oneShot('resumed')],
    });
    const { done } = reading(agent.run({ input: 'x', model: exact() }));
    await at(10_000);
    await done;
    expect([...replayed(logged).turns.values()].map((turn) => turn.sent)).toEqual([
      false,
      undefined,
    ]);
  });
});

function create(...sessions: Record<string, unknown>[]): FakeStep {
  return { type: 'toolCall', name: 'session_create', args: { sessions } };
}

function message(to: () => string, text: string): FakeStep {
  return {
    type: 'toolCall',
    name: 'session_message',
    args: () => ({ messages: [{ session_id: to(), text }] }),
  };
}

function childId(logged: readonly LogEvent[]): string {
  return ofType(logged, 'session.created').find((e) => e.parentSessionId !== undefined)!.sessionId;
}

function replayed(logged: readonly LogEvent[]) {
  const state = emptyState();
  for (const event of logged) apply(state, event);
  return state;
}
