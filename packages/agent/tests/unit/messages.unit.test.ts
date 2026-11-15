// Messages (RFC §11, D4): held until the target's output starts, delivered mid-turn or as a wake, the not-accepted
// queue, a child's report to its creator, terminal sessions, and the step cap on `message()` and wakes (D27).
import { afterEach, describe, expect, it, vi } from 'vitest';

import { resetBreaker } from '../../src/breaker.js';
import { errorSentence } from '../../src/errors.js';
import type { LogEvent } from '../../src/events.js';
import { onEvent } from '../../src/log.js';
import { messageText } from '../../src/messages.js';
import { fakeDeclaration, type FakeCall } from '../../src/testing/harness.js';
import {
  answer,
  failsBeforeAck,
  oneShot,
  type FakeAttempt,
  type FakeStep,
} from '../../src/testing/script.js';
import { sessionTools } from '../../src/tools/presets.js';
import {
  collect,
  exact,
  fakeSetup,
  final,
  ofType,
  reading,
  releaseAfterClose,
  stallAt,
  waitFor,
  parsed,
  type FakeSetup,
} from '../fake/agent.js';

afterEach(() => {
  resetBreaker();
  vi.useRealTimers();
});

const create = (...sessions: Record<string, unknown>[]): FakeStep => ({
  type: 'toolCall',
  name: 'session_create',
  args: { sessions },
});

/** A `session_message` step whose target and text are read when it plays. */
const message = (to: () => string, text: string): FakeStep => ({
  type: 'toolCall',
  name: 'session_message',
  args: () => ({ messages: [{ session_id: to(), text }] }),
});

const sessionIds = (logged: readonly LogEvent[]): string[] =>
  ofType(logged, 'session.created').map((event) => event.sessionId);

const turnEnd = (text: string): FakeStep => ({ type: 'turnEnd', text });

const ofSession = (calls: readonly FakeCall[], session: number): FakeCall[] =>
  calls.filter((call) => call.session === session);

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

describe('delivery (D4)', () => {
  it('a harness without midTurnInput gets a message as its next turn’s input, through turn(); the child’s finished turn reaches its creator', async () => {
    const { agent, fake, logged, timeline } = fakeSetup({
      harnesses: [
        {
          declaration: fakeDeclaration({ id: 'fake-a', midTurnInput: false }),
          attempts: [
            {
              turns: [
                [
                  create({ prompt: 'child', model: 'review' }),
                  { type: 'delay', ms: 20 },
                  turnEnd('top one'),
                ],
                answer('top two'),
              ],
            },
            oneShot('child text'),
          ],
        },
      ],
      config: { tools: [sessionTools] },
    });
    const events = await collect(agent.run({ input: 'x', model: exact() }));
    expect(final(events)).toMatchObject({ type: 'done', text: 'top two' });
    const [top, child] = sessionIds(logged);
    expect(fake.callsOf('message')).toHaveLength(0);
    expect(fake.callsOf('turn')).toEqual([
      { type: 'turn', session: 0, input: messageText(child!, 'child text') },
    ]);
    const [sent] = ofType(logged, 'message.sent');
    expect(sent).toMatchObject({ from: child, to: top, text: 'child text' });
    expect(ofType(logged, 'message.delivered')).toEqual([
      expect.objectContaining({ messageId: sent!.messageId }),
    ]);
    // Sent while the top session's turn ran; delivered with the wake's turn.started, after that turn's end.
    const finished = timeline.indexOf('turn.finished', timeline.indexOf('message.sent'));
    expect(timeline.indexOf('message.delivered')).toBeGreaterThan(finished);
    expect(timeline.indexOf('fake-a:turn#0')).toBeGreaterThan(
      timeline.indexOf('message.delivered'),
    );
  });

  it('returns session_create at the child’s acknowledgement, also when that is a vendor built-in tool call; a message follows it (D29 S1)', async () => {
    const { agent, fake, logged, timeline } = fakeSetup({
      attempts: [
        {
          turns: [
            [
              create({ prompt: 'child', model: 'review' }),
              message(() => sessionIds(logged)[1]!, 'early'),
              ...answer('top one'),
            ],
          ],
        },
        {
          gate: 'manual',
          messages: [{ accepted: true }],
          turns: [[{ type: 'builtinToolCall' }, { type: 'awaitMessage' }, ...answer('child')]],
        },
      ],
      config: { tools: [sessionTools] },
    });
    const reader = reading(agent.run({ input: 'x', model: exact() }));
    await waitFor(() => fake.callsOf('start').length === 2, 'the child’s start');
    for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve));
    // No id before the acknowledgement: the call has not returned, so nothing can be sent.
    expect(fake.toolResults).toHaveLength(0);
    expect(ofType(logged, 'message.sent')).toHaveLength(0);
    fake.release(1);
    await reader.done;
    expect(final(reader.events)).toMatchObject({ type: 'done' });
    const child = sessionIds(logged)[1]!;
    const childOk = logged.findIndex(
      (e) => e.type === 'model.attempted' && e.sessionId === child && e.outcome === 'ok',
    );
    expect(timeline.indexOf('fake-a:message#1')).toBeGreaterThan(
      timeline.indexOf('model.attempted', timeline.indexOf('fake-a:start#1')),
    );
    expect(childOk).toBeGreaterThan(-1);
    expect(fake.callsOf('message')).toHaveLength(1);
  });

  it('a refused steer is queued and delivered by turn() after the target’s turn.finished', async () => {
    const { agent, fake, logged, timeline } = fakeSetup({
      attempts: [
        {
          turns: [
            [
              create({ prompt: 'child', model: 'review' }),
              message(() => sessionIds(logged)[1]!, 'steer'),
              ...answer('top one'),
            ],
          ],
        },
        {
          messages: [{ accepted: false }],
          turns: [
            [{ type: 'builtinToolCall' }, { type: 'delay', ms: 20 }, ...answer('child one')],
            answer('child two'),
          ],
        },
      ],
      config: { tools: [sessionTools] },
    });
    const events = await collect(agent.run({ input: 'x', model: exact() }));
    expect(final(events)).toMatchObject({ type: 'done' });
    const [top] = sessionIds(logged);
    expect(ofSession(fake.callsOf('message'), 1)).toEqual([
      { type: 'message', session: 1, input: messageText(top!, 'steer') },
    ]);
    expect(ofSession(fake.callsOf('turn'), 1)).toEqual([
      { type: 'turn', session: 1, input: messageText(top!, 'steer') },
    ]);
    const steer = ofType(logged, 'message.sent').find((m) => m.text === 'steer')!;
    const delivered = logged.findIndex(
      (e) => e.type === 'message.delivered' && e.messageId === steer.messageId,
    );
    const childFinished = logged.findIndex(
      (e) => e.type === 'turn.finished' && e.sessionId === sessionIds(logged)[1],
    );
    expect(delivered).toBeGreaterThan(childFinished);
    expect(timeline.indexOf('fake-a:turn#1')).toBeGreaterThan(timeline.indexOf('fake-a:message#1'));
    // Both of the child's turns reached its creator.
    expect(
      ofType(logged, 'message.sent')
        .filter((m) => m.to === top)
        .map((m) => m.text),
    ).toEqual(['child one', 'child two']);
  });

  /**
   * The child's turn end and the top session's final `turnEnd` are pushed in one tick, the child's first: the core
   * sends the report while the top session's turn is still open in the core and already over in the fake.
   */
  async function reportAfterFinalEnd(
    extra: {
      readonly maxSteps?: number;
      readonly topTurns?: FakeStep[][];
      readonly more?: FakeAttempt[];
    } = {},
  ) {
    const setup = fakeSetup({
      attempts: [
        {
          messages: [{ accepted: true }, { accepted: true }],
          turns: [
            [create({ prompt: 'child', model: 'review' }), { type: 'hold' }, turnEnd('top one')],
            ...(extra.topTurns ?? []),
          ],
        },
        { turns: [[{ type: 'builtinToolCall' }, { type: 'hold' }, turnEnd('child report')]] },
        ...(extra.more ?? []),
      ],
      config: {
        tools: [sessionTools],
        ...(extra.maxSteps === undefined ? {} : { maxSteps: extra.maxSteps }),
      },
    });
    const reader = reading(setup.agent.run({ input: 'x', model: exact() }));
    await waitFor(() => ofType(setup.logged, 'turn.started').length === 2, 'both turns');
    for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve));
    setup.fake.release(1);
    setup.fake.release(0);
    await reader.done;
    return { ...setup, events: reader.events };
  }

  it('a message handed over after the fake’s final turnEnd is not accepted, queued, and delivered by turn() once turn.finished is applied; a mid-turn message in that turn is accepted', async () => {
    const { fake, logged, events, timeline } = await reportAfterFinalEnd({
      topTurns: [
        [
          create({ prompt: 'second', model: 'review' }),
          { type: 'awaitMessage' },
          turnEnd('top two'),
        ],
      ],
      more: [oneShot('second report')],
    });
    expect(final(events)).toMatchObject({ type: 'done', text: 'top two' });
    const [, child, second] = sessionIds(logged);
    const top0 = ofSession(fake.calls, 0).map((c) => c.type);
    expect(top0).toEqual(['start', 'message', 'turn', 'message', 'close']);
    expect(ofSession(fake.callsOf('turn'), 0)).toEqual([
      { type: 'turn', session: 0, input: messageText(child!, 'child report') },
    ]);
    expect(ofSession(fake.callsOf('message'), 0)[1]).toMatchObject({
      input: messageText(second!, 'second report'),
    });
    const [report, secondReport] = ofType(logged, 'message.sent');
    expect(ofType(logged, 'message.delivered').map((d) => d.messageId)).toEqual([
      report!.messageId,
      secondReport!.messageId,
    ]);
    // The refused report is delivered by the wake, after the top session's first turn is logged finished.
    const topFinished = timeline.indexOf('turn.finished');
    expect(timeline.indexOf('fake-a:message#0')).toBeLessThan(timeline.indexOf('fake-a:turn#0'));
    expect(timeline.indexOf('message.delivered')).toBeGreaterThan(topFinished);
  });

  it('with two steps left, a report not accepted after the final turnEnd gives its step back, so the wake’s turn() (2 steps) is made (D27)', async () => {
    const { fake, logged, events } = await reportAfterFinalEnd({ maxSteps: 4 });
    expect(final(events)).toMatchObject({ type: 'done' });
    expect(ofSession(fake.callsOf('message'), 0)).toHaveLength(1);
    expect(ofSession(fake.callsOf('turn'), 0)).toHaveLength(1);
    expect(ofType(logged, 'message.delivered')).toHaveLength(1);
    expect(ofType(logged, 'turn.started').length + ofType(logged, 'message.delivered').length).toBe(
      4,
    );
  });
});

describe('the wake under the cap (D27)', () => {
  it('with one step left, the wake’s turn() (2 steps) is not made: no turn(), the run ends max_steps', async () => {
    const setup = fakeSetup({
      attempts: [
        {
          turns: [
            [
              create({ prompt: 'child', model: 'review' }),
              { type: 'delay', ms: 30 },
              turnEnd('top one'),
            ],
            answer('never'),
          ],
        },
        oneShot('child report'),
      ],
      config: { tools: [sessionTools], maxSteps: 3 },
    });
    const events = await collect(setup.agent.run({ input: 'x', model: exact(), runId: 'cap-w' }));
    expect(final(events)).toMatchObject({
      type: 'error',
      kind: 'max_steps',
      message:
        'run cap-w stopped at maxSteps (3): raise createAgent({ maxSteps }) and continue the run',
    });
    // The report's mid-turn message() was made and not accepted; its wake would pass the cap.
    expect(ofSession(setup.fake.callsOf('message'), 0)).toHaveLength(1);
    expect(setup.fake.callsOf('turn')).toHaveLength(0);
    expect(ofType(setup.logged, 'message.delivered')).toHaveLength(0);
    expect(ofType(setup.logged, 'run.stopped')).toEqual([
      expect.objectContaining({ outcome: 'error' }),
    ]);
  });
});

describe('terminal sessions (D4)', () => {
  it('a session_message to a session whose turn ended in error after its acknowledgement returns its sentence and queues nothing (D29 S4)', async () => {
    const { agent, fake, logged } = fakeSetup({
      attempts: [
        {
          turns: [
            [create({ prompt: 'child', model: 'review' }), ...answer('top one')],
            [message(() => sessionIds(logged)[1]!, 'are you there'), ...answer('top two')],
          ],
        },
        {
          turns: [
            [{ type: 'builtinToolCall' }, { type: 'error', kind: 'limit', message: 'cap hit' }],
          ],
        },
      ],
      config: { tools: [sessionTools] },
    });
    const events = await collect(agent.run({ input: 'x', model: exact() }));
    expect(final(events)).toMatchObject({ type: 'done', text: 'top two' });
    const [, child] = sessionIds(logged);
    expect(fake.callsOf('turn')).toEqual([
      {
        type: 'turn',
        session: 0,
        input: messageText(child!, errorSentence(child!, { kind: 'limit', message: 'cap hit' })),
      },
    ]);
    expect(fake.toolResults.at(-1)!.result).toEqual({
      ok: false,
      text: errorSentence(child!, { kind: 'limit', message: 'cap hit' }),
    });
    expect(ofSession(fake.calls, 1).map((c) => c.type)).toEqual(['start', 'close']);
    const terminalAt = logged.findIndex((e) => e.type === 'turn.finished' && e.sessionId === child);
    expect(
      logged.slice(terminalAt).filter((e) => e.type === 'message.sent' && e.to === child),
    ).toHaveLength(0);
  });
});

describe('a session whose events ended while idle (D29)', () => {
  const ended: FakeStep = { type: 'endEvents' };
  /** The run's stream, or a failure naming the hang. */
  const ending = async (run: ReturnType<FakeSetup['agent']['run']>) => {
    const reader = reading(run);
    const result = await Promise.race([
      reader.done.then(() => 'ended'),
      sleep(2000).then(() => 'hung'),
    ]);
    expect(result).toBe('ended');
    return reader.events;
  };

  /** What `session_list` showed the top session for its child. */
  const listedStatus = (fake: FakeSetup['fake']): unknown => {
    const listed = fake.toolResults.find((r) => r.name === 'session_list')!.result;
    const view = parsed(listed.text) as { sessions: { status: string }[] };
    return view.sessions[1]!.status;
  };

  /** A transient error after the final `turnEnd`: an app-server exit during a completed turn's clean (D29 S2). */
  const idleError: FakeStep[] = [
    { type: 'delay', ms: 1 },
    { type: 'error', kind: 'transient', message: 'the app-server exited during the clean' },
  ];

  it.each([
    ['its events end', [ended]],
    ['a transient error follows its final turnEnd', idleError],
  ])(
    'after %s, a message to it resumes it on its recorded cell with resumeId its id (D29 S2)',
    async (_, after) => {
      vi.useFakeTimers();
      const { agent, fake, logged } = fakeSetup({
        attempts: [
          {
            turns: [
              [
                create({ prompt: 'child', model: 'review' }),
                { type: 'delay', ms: 60 },
                { type: 'toolCall', name: 'session_list', args: {} },
                message(() => sessionIds(logged)[1]!, 'more'),
                // The resumed child reports before this turn ends.
                { type: 'delay', ms: 40 },
                ...answer('top one'),
              ],
              answer('top two'),
            ],
          },
          { turns: [[...answer('child done'), ...after]] },
          oneShot('child again'),
        ],
        config: { tools: [sessionTools] },
      });
      const reader = reading(agent.run({ input: 'x', model: exact() }));
      let over = false;
      void reader.done.then(() => (over = true));
      await vi.advanceTimersByTimeAsync(1000);
      expect(over).toBe(true);
      const events = reader.events;
      expect(final(events)).toMatchObject({ type: 'done', text: 'top two' });
      const [top, child] = sessionIds(logged);
      // A message would start it again, so it shows idle (D29), and the run went on.
      expect(listedStatus(fake)).toBe('idle');
      expect(ofType(logged, 'run.stopped')).toEqual([expect.objectContaining({ outcome: 'done' })]);
      expect(ofType(logged, 'message.sent').map((m) => m.text)).toEqual([
        'child done',
        'more',
        'child again',
      ]);
      // The ended object is closed once, the restart's at the end (D20).
      expect(ofSession(fake.callsOf('close'), 1)).toHaveLength(1);
      const restart = fake.callsOf('start')[2]!;
      expect(restart.input).toEqual(messageText(top!, 'more'));
      expect(restart.spec).toMatchObject({ resumeId: child, model: 'fake-model-1' });
      expect(fake.toolResults.find((r) => r.name === 'session_message')!.result.ok).toBe(true);
      // Both reports, the one before the death and the resumed one's, reach the top session in one wake.
      expect(fake.callsOf('turn')).toEqual([
        {
          type: 'turn',
          session: 0,
          input: [
            { type: 'text', text: messageText(child!, 'child done') },
            { type: 'text', text: messageText(child!, 'child again') },
          ],
        },
      ]);
      expect(ofType(logged, 'message.delivered')).toHaveLength(3);
    },
  );

  it('a steer accepted in a turn that then ends with a transient error is not answered, and the run ends done (D29 S2)', async () => {
    const { agent, fake, logged } = fakeSetup({
      attempts: [
        {
          turns: [
            [
              create({ prompt: 'child', model: 'review' }),
              message(() => sessionIds(logged)[1]!, 'steer'),
              ...answer('top one'),
            ],
            // The wake's turn outlasts the child's error, so the run is not stopping when it lands.
            [
              { type: 'delay', ms: 30 },
              { type: 'toolCall', name: 'session_list', args: {} },
              ...answer('top two'),
            ],
          ],
        },
        {
          messages: [{ accepted: true }],
          turns: [
            [
              { type: 'builtinToolCall' },
              { type: 'delay', ms: 20 },
              turnEnd('child done'),
              ...idleError,
            ],
          ],
        },
      ],
      config: { tools: [sessionTools] },
      // A retry, were the error taken for one, would start at once and be seen.
      internals: { retryDelaysMs: [0, 0, 0] },
    });
    const events = await ending(agent.run({ input: 'x', model: exact() }));
    expect(final(events)).toMatchObject({ type: 'done', text: 'top two' });
    const [top, child] = sessionIds(logged);
    // The error, after the turn's end, is the vendor going away while idle: no second turn, no retry, no error.
    expect(
      ofType(logged, 'turn.finished')
        .filter((e) => e.sessionId === child)
        .map((e) => ({ error: e.error, retry: e.retry })),
    ).toEqual([{ error: undefined, retry: undefined }]);
    // Idle, not retrying: a message would resume it.
    expect(listedStatus(fake)).toBe('idle');
    expect(ofSession(fake.callsOf('message'), 1)).toEqual([
      { type: 'message', session: 1, input: messageText(top!, 'steer') },
    ]);
    // Accepted, so delivered; no later turn or resume carries it.
    const steer = ofType(logged, 'message.sent').find((m) => m.text === 'steer')!;
    expect(ofType(logged, 'message.delivered').map((d) => d.messageId)).toContain(steer.messageId);
    expect(fake.callsOf('start')).toHaveLength(2);
    expect(ofSession(fake.callsOf('turn'), 1)).toEqual([]);
  });

  it('a report pending for it resumes it on its recorded cell with resumeId its id (D29 S2)', async () => {
    const { agent, fake, logged } = fakeSetup({
      attempts: [
        { turns: [[create({ prompt: 'child', model: 'review' }), ...answer('delegated'), ended]] },
        // Reports only once the top session's events have ended: a timer here raced the core.
        { turns: [[{ type: 'acknowledged' }, { type: 'hold' }, ...answer('report')]] },
        oneShot('final'),
      ],
      config: {
        tools: [sessionTools],
        // A runner starved while the top session's turn is applied: the order must hold through it.
        eventLog: [stallAt((e) => e.type === 'turn.finished' && e.sessionId === 'fake-a-s0', 80)],
      },
    });
    // Awaited together, so a release that times out leaves no unhandled rejection from the reading.
    const [events] = await Promise.all([
      ending(agent.run({ input: 'x', model: exact() })),
      releaseAfterClose(fake, { ended: 0, held: 1 }),
    ]);
    expect(final(events)).toMatchObject({ type: 'done', text: 'final' });
    const [, child] = sessionIds(logged);
    const restart = fake.callsOf('start')[2]!;
    expect(restart.input).toEqual(messageText(child!, 'report'));
    expect(restart.spec).toMatchObject({ resumeId: 'fake-a-s0', model: 'fake-model' });
    expect(ofType(logged, 'message.delivered')).toHaveLength(1);
  });

  it('a child acknowledged on its second cell is resumed there alone: its resume failing transient moves to no other cell and makes it error (D29 S2)', async () => {
    const { agent, fakes, logged, timeline } = fakeSetup({
      harnesses: [
        {
          declaration: fakeDeclaration({ id: 'fake-a' }),
          attempts: [
            {
              turns: [
                [
                  create({ prompt: 'child', model: 'review' }),
                  { type: 'delay', ms: 60 },
                  message(() => sessionIds(logged)[1]!, 'more'),
                  ...answer('top one'),
                ],
                // Woken by the child's first report, which waited for this turn's end.
                answer('top two'),
              ],
            },
            failsBeforeAck('transient'),
          ],
        },
        {
          declaration: fakeDeclaration({ id: 'fake-b' }),
          attempts: [{ turns: [[...answer('child done'), ended]] }, failsBeforeAck('transient')],
        },
      ],
      config: { tools: [sessionTools] },
    });
    const events = await ending(agent.run({ input: 'x', model: exact() }));
    const [, child] = sessionIds(logged);
    // fake-a: the top session and the child's first cell; the restart is on fake-b, its recorded cell, alone.
    expect(fakes[0]!.callsOf('start')).toHaveLength(2);
    const [, restart] = fakes[1]!.callsOf('start');
    expect(restart!.spec).toMatchObject({ resumeId: child, model: 'fake-model-2' });
    expect(fakes[1]!.callsOf('start')).toHaveLength(2);
    // The first cell's failure came before the acknowledgement: logged by the creator's call (D29 S1).
    expect(ofType(logged, 'model.attempted').filter((e) => e.item === 0)).toEqual([
      expect.objectContaining({ harness: 'fake-a', outcome: 'error' }),
    ]);
    expect(ofType(logged, 'model.attempted').filter((e) => e.sessionId === child)).toEqual([
      expect.objectContaining({ harness: 'fake-b', outcome: 'ok' }),
      expect.objectContaining({ harness: 'fake-b', outcome: 'error' }),
    ]);
    // The sender, the creator, reads the sentence; the run goes on to done.
    expect(fakes[0]!.toolResults.find((r) => r.name === 'session_message')!.result).toEqual({
      ok: false,
      text: errorSentence(child!, { kind: 'transient', message: '' }),
    });
    expect(timeline.indexOf('run.stopped')).toBeGreaterThan(-1);
    expect(final(events)).toMatchObject({ type: 'done', text: 'top two' });
  });

  it('events that end while idle during a stop change nothing: no restart, the object closed with the rest after run.stopped', async () => {
    const { agent, fake, logged, timeline } = fakeSetup({
      attempts: [
        {
          turns: [[create({ prompt: 'child', model: 'review' }), { type: 'hold' }]],
          interrupts: [{ confirmMs: 200 }],
        },
        { turns: [[...answer('child done'), { type: 'delay', ms: 60 }, ended]] },
      ],
      config: { tools: [sessionTools] },
    });
    const run = agent.run({ input: 'x', model: exact() });
    const reader = reading(run);
    await waitFor(() => ofType(logged, 'turn.finished').length === 1, 'the child’s turn end');
    const settled = run.stop();
    await reader.done;
    await settled;
    expect(fake.callsOf('start')).toHaveLength(2);
    expect(ofSession(fake.callsOf('close'), 1)).toHaveLength(1);
    // The session was left as it was: finish() closed it, after run.stopped, not at its events' end.
    expect(timeline.indexOf('fake-a:close#1')).toBeGreaterThan(timeline.indexOf('run.stopped'));
    expect(final(reader.events)).toMatchObject({ type: 'error', kind: 'aborted' });
  });
});

describe('late answers to message() (D27)', () => {
  // The steer is handed over mid-turn and answered accepted at 100 ms, after the child's turn ended at about 30 ms:
  // the turn's own end found it unanswered and could not quiet the run, so the answer must (D4).
  it.each([
    ['its target stays idle', []],
    [
      'its target’s events then end',
      [{ type: 'delay', ms: 200 }, { type: 'endEvents' }] as FakeStep[],
    ],
  ])(
    'an accepted answer that lands after its target’s turn ended, when %s, is delivered once and the run ends done',
    async (_, tail) => {
      vi.useFakeTimers();
      const { agent, logged } = fakeSetup({
        attempts: [
          {
            turns: [
              [
                create({ prompt: 'child', model: 'review' }),
                { type: 'delay', ms: 5 },
                message(() => sessionIds(logged)[1]!, 'hi'),
                turnEnd('top'),
              ],
              answer('top again'),
            ],
          },
          {
            turns: [
              [
                { type: 'builtinToolCall' },
                { type: 'delay', ms: 30 },
                turnEnd('child done'),
                ...tail,
              ],
            ],
            messages: [{ accepted: true, delayMs: 100 }],
          },
        ],
        config: { tools: [sessionTools] },
      });
      const reader = reading(agent.run({ input: 'x', model: exact() }));
      let over = false;
      void reader.done.then(() => (over = true));
      await vi.advanceTimersByTimeAsync(1000);
      expect(over).toBe(true);
      expect(final(reader.events)).toMatchObject({ type: 'done' });
      const hi = ofType(logged, 'message.sent').find((m) => m.text === 'hi')!;
      expect(
        ofType(logged, 'message.delivered').filter((m) => m.messageId === hi.messageId),
      ).toHaveLength(1);
      expect(ofType(logged, 'run.stopped')).toEqual([expect.objectContaining({ outcome: 'done' })]);
    },
  );

  it('an accepted answer that lands during the wait, after its target’s turn was aborted and before run.stopped, is dropped unlogged', async () => {
    let sent!: () => void;
    const messaged = new Promise<void>((resolve) => {
      sent = resolve;
    });
    let release!: () => void;
    const aborted = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { agent, fake, logged } = fakeSetup({
      attempts: [
        {
          turns: [
            [
              create({ prompt: 'child', model: 'review' }),
              { type: 'delay', ms: 10 },
              message(() => sessionIds(logged)[1]!, 'hi'),
              { type: 'hold' },
            ],
          ],
          interrupts: [{ confirmMs: 300 }],
        },
        {
          turns: [[{ type: 'builtinToolCall' }, { type: 'hold' }]],
          messages: [{ accepted: true, after: aborted }],
        },
      ],
      config: {
        tools: [sessionTools],
        // The answer lands as the child's turn is aborted; run.stopped waits for the top session's confirmation.
        eventLog: [
          onEvent((event) => {
            if (event.type === 'message.sent') sent();
            if (
              event.type === 'turn.finished' &&
              event.sessionId === sessionIds(logged)[1] &&
              event.outcome === 'aborted'
            )
              release();
          }),
        ],
      },
    });
    const run = agent.run({ input: 'x', model: exact() });
    const reader = reading(run);
    await messaged;
    expect(fake.callsOf('message')).toHaveLength(1);
    const settled = run.stop();
    await aborted;
    // The answer is in; the child's turn is aborted and run.stopped is not logged yet.
    expect(ofType(logged, 'run.stopped')).toHaveLength(0);
    await reader.done;
    await settled;
    expect(ofType(logged, 'message.delivered')).toHaveLength(0);
  });

  it('an accepted answer that lands after run.stopped, for a turn that ended in error, is dropped unlogged', async () => {
    let sent!: () => void;
    const messaged = new Promise<void>((resolve) => {
      sent = resolve;
    });
    let ended!: () => void;
    const errored = new Promise<void>((resolve) => {
      ended = resolve;
    });
    let release!: () => void;
    const stopped = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { agent, fake, logged } = fakeSetup({
      attempts: [
        {
          turns: [
            [
              create({ prompt: 'child', model: 'review' }),
              { type: 'delay', ms: 10 },
              message(() => sessionIds(logged)[1]!, 'hi'),
              { type: 'hold' },
            ],
          ],
        },
        {
          turns: [
            [
              { type: 'builtinToolCall' },
              { type: 'hold' },
              { type: 'error', kind: 'transient', message: 'went away' },
            ],
          ],
          messages: [{ accepted: true, after: stopped }],
          close: { delayMs: 300 },
        },
      ],
      config: {
        tools: [sessionTools],
        eventLog: [
          onEvent((event) => {
            if (event.type === 'message.sent') sent();
            if (event.type === 'turn.finished' && event.sessionId === sessionIds(logged)[1])
              ended();
            if (event.type === 'run.stopped') release();
          }),
        ],
      },
    });
    const run = agent.run({ input: 'x', model: exact() });
    const reader = reading(run);
    // The child's turn ends in error once the message is handed over, its answer still to come.
    await messaged;
    fake.release(1);
    await errored;
    const [, child] = sessionIds(logged);
    expect(ofType(logged, 'turn.finished').find((e) => e.sessionId === child)).toMatchObject({
      outcome: 'error',
    });
    const settled = run.stop();
    await stopped;
    // run.stopped is logged and the final event waits for the child's close(); the answer lands now.
    expect(ofType(logged, 'run.stopped')).toHaveLength(1);
    expect(ofSession(fake.callsOf('message'), 1)).toHaveLength(1);
    await reader.done;
    await settled;
    expect(ofType(logged, 'message.delivered')).toHaveLength(0);
  });
});

describe('the step cap on messages (D27)', () => {
  it('two sessions messaging each other mid-turn reach maxSteps through message() alone; both turns aborted before run.stopped', async () => {
    const accept = [{ accepted: true }, { accepted: true }, { accepted: true }];
    const { agent, fake, logged, timeline } = fakeSetup({
      attempts: [
        {
          messages: accept,
          turns: [
            [
              create({ prompt: 'child', model: 'review' }),
              { type: 'delay', ms: 5 },
              message(() => sessionIds(logged)[1]!, 'one'),
              { type: 'delay', ms: 10 },
              message(() => sessionIds(logged)[1]!, 'two'),
              { type: 'hold' },
            ],
          ],
        },
        {
          messages: accept,
          turns: [
            [
              { type: 'builtinToolCall' },
              message(() => sessionIds(logged)[0]!, 'a'),
              { type: 'delay', ms: 10 },
              message(() => sessionIds(logged)[0]!, 'b'),
              { type: 'hold' },
            ],
          ],
        },
      ],
      config: { tools: [sessionTools], maxSteps: 5 },
    });
    const events = await collect(agent.run({ input: 'x', model: exact(), runId: 'cap-m' }));
    expect(final(events)).toMatchObject({ type: 'error', kind: 'max_steps' });
    // Turns took two steps; the three message() calls the rest, to both sessions, alternately.
    expect(fake.callsOf('message').map((c) => c.session)).toEqual([0, 1, 0]);
    expect(fake.callsOf('turn')).toHaveLength(0);
    const finished = ofType(logged, 'turn.finished');
    expect(finished.map((f) => f.outcome)).toEqual(['aborted', 'aborted']);
    const stopped = timeline.lastIndexOf('run.stopped');
    expect(timeline.lastIndexOf('turn.finished')).toBeLessThan(stopped);
    expect(ofType(logged, 'run.stopped')).toEqual([expect.objectContaining({ outcome: 'error' })]);
  });

  /**
   * A top session creating two children, each creating a grandchild whose report reaches it mid-turn. A child answers
   * its `message()` on an event, never on a delay: how far apart the grandchildren report is the scheduler's choice,
   * so an answer timed from one report can land on either side of the other report and of `run.stopped`.
   */
  function twoReports(options: {
    maxSteps: number;
    answers: 'once both are sent' | 'after run.stopped';
    hold: boolean;
    closeMs?: number;
  }) {
    let sent = 0;
    let release!: () => void;
    const answered = new Promise<void>((resolve) => {
      release = resolve;
    });
    const child: FakeAttempt = {
      messages: [{ accepted: true, after: answered }],
      ...(options.closeMs === undefined ? {} : { close: { delayMs: options.closeMs } }),
      turns: [
        [
          create({ prompt: 'grandchild', model: 'review' }),
          ...(options.hold ? [{ type: 'hold' } as const] : [{ type: 'awaitMessage' } as const]),
          turnEnd('child done'),
        ],
      ],
    };
    return fakeSetup({
      attempts: [
        {
          turns: [
            [
              create({ prompt: 'a', model: 'review' }, { prompt: 'b', model: 'review' }),
              { type: 'hold' },
            ],
          ],
        },
        child,
        child,
        oneShot('ga'),
        oneShot('gb'),
      ],
      config: {
        tools: [sessionTools],
        maxSteps: options.maxSteps,
        // `message.sent` is logged when a report is sent. With a step left, `message()` follows in the same call,
        // before the released answer can land.
        eventLog: [
          onEvent((event) => {
            if (options.answers === 'once both are sent') {
              if (event.type === 'message.sent' && (sent += 1) === 2) release();
            } else if (event.type === 'run.stopped') release();
          }),
        ],
      },
    });
  }

  it('two reports to two mid-turn sessions with one step left make one message(); the late answer is dropped unlogged', async () => {
    const { agent, fake, logged } = twoReports({
      maxSteps: 6,
      answers: 'after run.stopped',
      hold: true,
    });
    const events = await collect(agent.run({ input: 'x', model: exact(), runId: 'cap-r' }));
    expect(final(events)).toMatchObject({
      type: 'error',
      kind: 'max_steps',
      message:
        'run cap-r stopped at maxSteps (6): raise createAgent({ maxSteps }) and continue the run',
    });
    expect(fake.callsOf('message')).toHaveLength(1);
    const count = logged.length;
    expect(logged.at(-1)).toMatchObject({ type: 'run.stopped', outcome: 'error' });
    await sleep(150);
    expect(logged).toHaveLength(count);
    expect(ofType(logged, 'message.delivered')).toHaveLength(0);
  });

  it('an accepted answer that lands after run.stopped, while the final event waits for close(), is dropped unlogged', async () => {
    const { agent, fake, logged } = twoReports({
      maxSteps: 6,
      answers: 'after run.stopped',
      hold: true,
      closeMs: 300,
    });
    const started = Date.now();
    const events = await collect(agent.run({ input: 'x', model: exact() }));
    // The final event waited for the children's close(), past the answer at run.stopped.
    expect(Date.now() - started).toBeGreaterThanOrEqual(250);
    expect(final(events)).toMatchObject({ type: 'error', kind: 'max_steps' });
    expect(fake.callsOf('message')).toHaveLength(1);
    expect(logged.at(-1)).toMatchObject({ type: 'run.stopped', outcome: 'error' });
    expect(ofType(logged, 'message.delivered')).toHaveLength(0);
  });

  it('with two steps left both message() calls are made before either answer, and both are accepted', async () => {
    const { agent, fake, logged, timeline } = twoReports({
      maxSteps: 7,
      answers: 'once both are sent',
      hold: false,
    });
    const events = await collect(agent.run({ input: 'x', model: exact() }));
    expect(final(events)).toMatchObject({ type: 'error', kind: 'max_steps' });
    expect(fake.callsOf('message')).toHaveLength(2);
    const firstDelivered = timeline.indexOf('message.delivered');
    expect(timeline.indexOf('fake-a:message#1')).toBeLessThan(firstDelivered);
    expect(timeline.indexOf('fake-a:message#2')).toBeLessThan(firstDelivered);
    expect(ofType(logged, 'message.delivered')).toHaveLength(2);
    // The run went on past them: both children ended their turns, and their reports met the cap.
    expect(
      ofType(logged, 'turn.finished').filter((f) => f.outcome === 'done').length,
    ).toBeGreaterThanOrEqual(3);
  });
});
