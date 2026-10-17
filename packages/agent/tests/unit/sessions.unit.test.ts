// Sessions (RFC §11, D4, D9, D26, D27): the run's session registry, `sessionTools`, the step cap across sessions,
// and children's resolution, fallback and breaker.
import { afterEach, describe, expect, it, vi } from 'vitest';

import { resetBreaker, trip } from '../../src/breaker.js';
import type { RoutingTable } from '../../src/contracts.js';
import type { LogEvent } from '../../src/events.js';
import { emptyState } from '../../src/log.js';
import { SessionRun, sessionView } from '../../src/sessions.js';
import { fakeDeclaration } from '../../src/testing/harness.js';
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
  parsed,
  reading,
  waitFor,
} from '../fake/agent.js';
import { fakeTable } from '../fake/registry.js';

afterEach(() => {
  resetBreaker();
  vi.useRealTimers();
});

const create = (...sessions: Record<string, unknown>[]): FakeStep => ({
  type: 'toolCall',
  name: 'session_create',
  args: { sessions },
});

/** The children's ids the first `session_create` of the run returned. */
const childIds = (logged: readonly LogEvent[]): string[] =>
  ofType(logged, 'session.created')
    .filter((event) => event.parentSessionId !== undefined)
    .map((event) => event.sessionId);

describe('the session registry (D4, D7)', () => {
  it('names every session by its harness’s id; session.created records the harness, model and tooling (D29 S1)', async () => {
    const first = fakeSetup({ attempts: [oneShot('a'), oneShot('b')] });
    const one = await collect(first.agent.run({ input: 'x', model: exact(), tooling: 'builtin' }));
    const two = await collect(first.agent.run({ input: 'x', model: exact() }));
    const [created] = ofType(one, 'session.created');
    expect(created).toMatchObject({
      sessionId: 'fake-a-s0',
      harness: 'fake-a',
      model: 'fake-model',
      tooling: 'builtin',
    });
    expect(created).not.toHaveProperty('parentSessionId');
    expect(ofType(two, 'session.created')[0]?.sessionId).toBe('fake-a-s1');
  });
});

describe('session_create (D26)', () => {
  /** A one-item call refused at creation: a tool error whose one entry is the line (D29 S12). */
  const refusal = (line: string): string => JSON.stringify({ sessions: [{ error: line }] });

  it('creates a batch of children at once, logs session.created per child with its parent, prompt, category and tooling, and returns their ids', async () => {
    const { agent, fake, logged } = fakeSetup({
      attempts: [
        {
          turns: [
            [
              create(
                { prompt: 'first child', model: 'review' },
                { prompt: 'second child', model: 'review', tooling: 'none' },
              ),
              ...answer('top done'),
            ],
            answer('after the reports'),
          ],
        },
        oneShot('one'),
        oneShot('two'),
      ],
      config: { tools: [sessionTools] },
    });
    const events = await collect(agent.run({ input: 'x', model: exact() }));
    expect(final(events)).toMatchObject({ type: 'done' });
    const top = ofType(events, 'session.created')[0]!.sessionId;
    const children = ofType(events, 'session.created').slice(1);
    expect(children).toEqual([
      expect.objectContaining({
        parentSessionId: top,
        category: 'review',
        harness: 'fake-a',
        tooling: 'full',
        prompt: 'first child',
      }),
      expect.objectContaining({
        parentSessionId: top,
        category: 'review',
        harness: 'fake-a',
        tooling: 'none',
        prompt: 'second child',
      }),
    ]);
    expect(parsed(fake.toolResults[0]!.result.text)).toEqual({
      sessions: children.map((c) => ({ session_id: c.sessionId })),
    });
    const starts = fake.callsOf('start') as { spec: { tooling: string }; input: unknown }[];
    expect(starts.map((s) => [s.input, s.spec.tooling])).toEqual([
      ['x', 'full'],
      ['first child', 'full'],
      ['second child', 'none'],
    ]);
    expect(childIds(logged)).toEqual(children.map((c) => c.sessionId));
  });

  for (const [what, model, message] of [
    [
      'an exact model',
      { harness: 'fake-a', id: 'fake-model' },
      'session_create takes a category, not an exact model',
    ],
    [
      'a category with no cell on the agent’s harnesses',
      'elsewhere',
      "elsewhere has no model for this agent's harnesses",
    ],
    [
      'a media category',
      'image-high',
      'image-high is a media category; sessions take text categories',
    ],
  ] as const) {
    it(`refuses ${what} with invalid: no session.created or model.attempted, tool.calling and tool.called logged, no start, and the run goes on`, async () => {
      const table: RoutingTable = {
        ...fakeTable,
        elsewhere: {
          kind: 'text',
          cells: [{ harness: 'fake-z', model: 'm', effort: 'low', priority: 0 }],
        },
      };
      const { agent, fake } = fakeSetup({
        attempts: [{ turns: [[create({ prompt: 'p', model }), ...answer('went on')]] }],
        config: { tools: [sessionTools] },
        table,
      });
      const events = await collect(agent.run({ input: 'x', model: exact() }));
      expect(fake.toolResults[0]?.result).toEqual({ ok: false, text: refusal(message) });
      expect(
        ofType(events, 'session.created').filter((e) => e.parentSessionId !== undefined),
      ).toHaveLength(0);
      expect(ofType(events, 'model.attempted')).toHaveLength(1);
      expect(ofType(events, 'tool.calling')).toHaveLength(1);
      expect(ofType(events, 'tool.called')).toEqual([expect.objectContaining({ ok: false })]);
      expect(fake.callsOf('start')).toHaveLength(1);
      expect(final(events)).toMatchObject({ type: 'done', text: 'went on' });
    });
  }

  it('refuses a child above its creator’s tooling, and one at full on a harness with no workspace when the agent has one (D9)', async () => {
    const { agent, fake } = fakeSetup({
      harnesses: [
        {
          declaration: fakeDeclaration({ id: 'fake-a' }),
          attempts: [
            {
              turns: [[create({ prompt: 'p', model: 'review', tooling: 'full' }), ...answer('a')]],
            },
          ],
        },
      ],
      config: { tools: [sessionTools] },
    });
    await collect(agent.run({ input: 'x', model: exact(), tooling: 'builtin' }));
    expect(fake.toolResults[0]?.result).toEqual({
      ok: false,
      text: refusal("tooling 'full' is above its creator's 'builtin'"),
    });
    const noWorkspace = fakeSetup({
      harnesses: [
        {
          declaration: fakeDeclaration({ id: 'fake-a' }),
          attempts: [{ turns: [[create({ prompt: 'p', model: 'other' }), ...answer('a')]] }],
        },
        { declaration: fakeDeclaration({ id: 'fake-b', workspace: false }), attempts: [] },
      ],
      table: {
        other: {
          kind: 'text',
          cells: [{ harness: 'fake-b', model: 'm', effort: 'low', priority: 0 }],
        },
      },
      config: { tools: [sessionTools], workspace: true },
    });
    const events = await collect(noWorkspace.agent.run({ input: 'x', model: exact() }));
    expect(noWorkspace.fake.toolResults[0]?.result).toEqual({
      ok: false,
      text: refusal(
        "fake-b does not support workspace settings or mcp servers; start it at 'builtin'",
      ),
    });
    expect(ofType(events, 'session.created')).toHaveLength(1);
  });

  it('refuses a batch with no session, and a child with no prompt', async () => {
    const { agent, fake } = fakeSetup({
      attempts: [
        {
          turns: [
            [
              { type: 'toolCall', name: 'session_create', args: { sessions: [] } },
              create({ prompt: '', model: 'review' }),
              ...answer('a'),
            ],
          ],
        },
      ],
      config: { tools: [sessionTools] },
    });
    await collect(agent.run({ input: 'x', model: exact() }));
    expect(fake.toolResults.map((r) => r.result.ok)).toEqual([false, false]);
    expect(fake.toolResults[1]?.result.text).toBe(refusal('a session needs a prompt'));
  });
});

describe('session_list and session_read', () => {
  it('show the run’s sessions, the caller marked, and refuse an id from another run of the same agent as unknown', async () => {
    let foreign = '';
    const { agent, fake, logged } = fakeSetup({
      attempts: [
        {
          turns: [
            [create({ prompt: 'child', model: 'review' }), ...answer('first run')],
            answer('done'),
          ],
        },
        oneShot('child result'),
        {
          turns: [
            [
              { type: 'toolCall', name: 'session_list', args: {} },
              { type: 'toolCall', name: 'session_read', args: () => ({ session_ids: [foreign] }) },
              {
                type: 'toolCall',
                name: 'session_message',
                args: () => ({ messages: [{ session_id: foreign, text: 'hi' }] }),
              },
              ...answer('second run'),
            ],
          ],
        },
      ],
      config: { tools: [sessionTools] },
    });
    expect(final(await collect(agent.run({ input: 'x', model: exact() })))).toMatchObject({
      type: 'done',
    });
    foreign = childIds(logged)[0]!;
    const second = await collect(agent.run({ input: 'y', model: exact() }));
    const top = ofType(second, 'session.created')[0]!.sessionId;
    const [list, read, message] = fake.toolResults.slice(-3).map((r) => r.result);
    expect(parsed(list!.text)).toEqual({
      sessions: [
        expect.objectContaining({ session_id: top, you: true, status: 'running', model: exact() }),
      ],
    });
    expect(read).toEqual({ ok: false, text: `invalid: unknown session ${foreign}` });
    expect(message).toEqual({ ok: false, text: `invalid: unknown session ${foreign}` });
    expect(ofType(second, 'message.sent')).toHaveLength(0);
  });

  it('session_read gives a child’s parent, prompt, cell and last result', async () => {
    const { agent, fake, logged } = fakeSetup({
      attempts: [
        {
          turns: [
            [create({ prompt: 'child', model: 'review' }), ...answer('waiting')],
            [
              {
                type: 'toolCall',
                name: 'session_read',
                args: () => ({ session_ids: childIds(logged) }),
              },
              ...answer('read it'),
            ],
          ],
        },
        oneShot('child result'),
      ],
      config: { tools: [sessionTools] },
    });
    const events = await collect(agent.run({ input: 'x', model: exact() }));
    const top = ofType(events, 'session.created')[0]!.sessionId;
    const child = childIds(logged)[0]!;
    expect(parsed(fake.toolResults.at(-1)!.result.text)).toEqual({
      sessions: [
        {
          session_id: child,
          parent_session_id: top,
          model: 'review',
          tooling: 'full',
          prompt: 'child',
          status: 'idle',
          harness: 'fake-a',
          harness_model: 'fake-model-1',
          effort: 'high',
          last_result: 'child result',
        },
      ],
    });
  });
});

describe('the step cap on session_create’s children (D27)', () => {
  it('starts only the child that fits; child 2 is never started or created; child 1, unacknowledged, is interrupted, then killed at 30 s, logged aborted', async () => {
    vi.useFakeTimers();
    const child1: FakeAttempt = {
      gate: 'manual',
      turns: [answer('never')],
      interrupts: [{ confirmMs: 'never' }],
    };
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
        child1,
        oneShot('never started'),
      ],
      config: { tools: [sessionTools], maxSteps: 2 },
    });
    const reader = reading(agent.run({ input: 'x', model: exact(), runId: 'r1' }));
    await vi.advanceTimersByTimeAsync(0);
    expect(fake.callsOf('start')).toHaveLength(2);
    expect(childIds(logged)).toEqual([]);
    expect(timeline).toContain('fake-a:interrupt#1');
    expect(fake.callsOf('kill')).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(29_999);
    expect(fake.callsOf('kill')).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    await reader.done;
    expect(fake.calls.filter((c) => c.type === 'kill').map((c) => c.session)).toContain(1);
    const stopped = timeline.indexOf('run.stopped');
    expect(timeline.indexOf('fake-a:interrupt#1')).toBeLessThan(stopped);
    expect(timeline.indexOf('fake-a:kill#1')).toBeLessThan(stopped);
    expect(timeline.indexOf('fake-a:interrupt#1')).toBeLessThan(timeline.indexOf('fake-a:kill#1'));
    // An unacknowledged child's attempt is logged by its creator's call and item (D29 S1).
    const attempts = ofType(logged, 'model.attempted').filter((e) => e.callId !== undefined);
    expect(attempts).toEqual([
      expect.objectContaining({
        item: 0,
        outcome: 'error',
        error: expect.objectContaining({ kind: 'aborted' }) as unknown,
      }),
    ]);
    // The pending session_create never returns (D29 S12).
    expect(ofType(logged, 'tool.called')).toHaveLength(0);
    expect(final(reader.events)).toMatchObject({
      type: 'error',
      kind: 'max_steps',
      message:
        'run r1 stopped at maxSteps (2): raise createAgent({ maxSteps }) and continue the run',
    });
  });
});

describe('fallback and the breaker for children (RFC §10, D4, D6, D27)', () => {
  /** fake-a then fake-b, as the `review` table orders them; the top session runs on fake-a first. */
  const twoHarnesses = (a: FakeAttempt[], b: FakeAttempt[], maxSteps?: number) =>
    fakeSetup({
      harnesses: [
        { declaration: fakeDeclaration({ id: 'fake-a' }), attempts: a },
        { declaration: fakeDeclaration({ id: 'fake-b' }), attempts: b },
      ],
      config: { tools: [sessionTools], ...(maxSteps === undefined ? {} : { maxSteps }) },
    });

  /** Item `item`'s attempts: by its creator's call before the acknowledgement, by its id after (D29 S1). */
  const ofChild = (logged: readonly LogEvent[], item: number, child?: string) =>
    ofType(logged, 'model.attempted')
      .filter(
        (e) =>
          (e.callId !== undefined && e.item === item) ||
          (child !== undefined && e.sessionId === child),
      )
      .map((e) => [e.harness, e.outcome, e.error?.kind]);

  it('a child’s first cell failing transient before output with one step left starts its second cell: the failed attempt’s step is given back', async () => {
    const { agent, fakes, logged } = twoHarnesses(
      [
        { turns: [[create({ prompt: 'child', model: 'review' }), ...answer('top done')]] },
        failsBeforeAck('transient'),
      ],
      [oneShot('child done')],
      2,
    );
    const events = await collect(agent.run({ input: 'x', model: exact() }));
    const [child] = childIds(logged);
    expect(ofChild(logged, 0, child)).toEqual([
      ['fake-a', 'error', 'transient'],
      ['fake-b', 'ok', undefined],
    ]);
    expect(fakes[1]!.callsOf('start')).toHaveLength(1);
    expect(ofType(logged, 'turn.finished').find((e) => e.sessionId === child)).toMatchObject({
      outcome: 'done',
    });
    // The child's report would take a third step: the cap, not the fallback, ends the run.
    expect(final(events)).toMatchObject({ type: 'error', kind: 'max_steps' });
  });

  it('a fresh child whose first cell of two fails invalid before its acknowledgement starts no second cell; its item answers that one option and the run goes on (D29 S12)', async () => {
    const { agent, fake, fakes, logged } = twoHarnesses(
      [
        {
          turns: [[create({ prompt: 'child', model: 'review' }), ...answer('top done')]],
        },
        failsBeforeAck('invalid'),
      ],
      [oneShot('never')],
    );
    const events = await collect(agent.run({ input: 'x', model: exact() }));
    expect(ofChild(logged, 0)).toEqual([['fake-a', 'error', 'invalid']]);
    expect(fakes[1]!.callsOf('start')).toHaveLength(0);
    expect(fake.toolResults[0]?.result).toEqual({
      ok: false,
      text: JSON.stringify({
        sessions: [
          {
            error:
              'No session was created; fake-a fake-model-1 sent a request its harness rejected as invalid; create a new session.',
          },
        ],
      }),
    });
    expect(final(events)).toMatchObject({ type: 'done', text: 'top done' });
  });
});

describe('session_create settles per item (D29 S1, S12)', () => {
  const twoFakes = (a: FakeAttempt[], b: FakeAttempt[] = []) =>
    fakeSetup({
      harnesses: [
        { declaration: fakeDeclaration({ id: 'fake-a' }), attempts: a },
        { declaration: fakeDeclaration({ id: 'fake-b' }), attempts: b },
      ],
      config: { tools: [sessionTools] },
    });
  const result = (fake: {
    toolResults: { name: string; result: { ok: boolean; text: string } }[];
  }) => fake.toolResults.find((r) => r.name === 'session_create')!.result;
  const entries = (text: string) =>
    (parsed(text) as { sessions: Record<string, string>[] }).sessions;

  it('returns once both children acknowledged, at 50 ms, with both ids and none before', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { agent, fake, logged } = fakeSetup({
      attempts: [
        {
          turns: [
            [
              create({ prompt: 'a', model: 'review' }, { prompt: 'b', model: 'review' }),
              ...answer('t'),
            ],
            answer('w1'),
            answer('w2'),
          ],
        },
        {
          gate: { delayMs: 10 },
          turns: [[{ type: 'acknowledged' }, { type: 'hold' }, ...answer('a')]],
        },
        {
          gate: { delayMs: 50 },
          turns: [[{ type: 'acknowledged' }, { type: 'hold' }, ...answer('b')]],
        },
      ],
      config: { tools: [sessionTools] },
    });
    const run = agent.run({ input: 'x', model: exact() });
    const { done } = reading(run);
    await vi.advanceTimersByTimeAsync(49);
    expect(fake.toolResults.filter((r) => r.name === 'session_create')).toHaveLength(0);
    expect(childIds(logged)).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    const made = entries(result(fake).text);
    expect(made).toEqual(childIds(logged).map((id) => ({ session_id: id })));
    expect(made).toHaveLength(2);
    fake.release(1);
    fake.release(2);
    await vi.advanceTimersByTimeAsync(10);
    await done;
  });

  it('logs a child’s failed first cell as model.attempted{callId, item} and runs it on its second cell, the result unchanged', async () => {
    const { agent, fakes, logged } = twoFakes(
      [
        {
          turns: [[create({ prompt: 'a', model: 'review' }), ...answer('t')], answer('w')],
        },
        failsBeforeAck('transient'),
      ],
      [oneShot('b')],
    );
    await collect(agent.run({ input: 'x', model: exact() }));
    const calling = ofType(logged, 'tool.calling').find((e) => e.tool === 'session_create')!;
    const failed = ofType(logged, 'model.attempted').find((e) => e.outcome === 'error')!;
    expect(failed).toMatchObject({ callId: calling.callId, item: 0, harness: 'fake-a' });
    expect(failed).not.toHaveProperty('sessionId');
    expect(entries(result(fakes[0]!).text)).toEqual([{ session_id: childIds(logged)[0] }]);
  });

  it('a one-item call whose child fails auth then invalid is a tool error listing both, logs two attempts and no session.created, and the run goes on', async () => {
    const { agent, fakes, logged } = twoFakes(
      [
        { turns: [[create({ prompt: 'a', model: 'review' }), ...answer('top')]] },
        failsBeforeAck('auth'),
      ],
      [failsBeforeAck('invalid')],
    );
    const events = await collect(agent.run({ input: 'x', model: exact() }));
    const answered = result(fakes[0]!);
    expect(answered.ok).toBe(false);
    expect(entries(answered.text)).toEqual([
      {
        error:
          "No session was created; fake-a fake-model-1 lost its harness's login; fake-b fake-model-2 sent a request its harness rejected as invalid; create a new session.",
      },
    ]);
    const calling = ofType(logged, 'tool.calling')[0]!;
    expect(
      ofType(logged, 'model.attempted')
        .filter((e) => e.outcome === 'error')
        .map((e) => [e.callId, e.item]),
    ).toEqual([
      [calling.callId, 0],
      [calling.callId, 0],
    ]);
    expect(childIds(logged)).toHaveLength(0);
    expect(final(events)).toMatchObject({ type: 'done' });
  });

  it('a batch whose second child fails invalid returns [{ session_id }, { error }], not a tool error', async () => {
    const table: RoutingTable = {
      ...fakeTable,
      only: {
        kind: 'text',
        cells: [{ harness: 'fake-b', model: 'm', effort: 'high', priority: 0 }],
      },
    };
    const { agent, fakes, logged } = fakeSetup({
      harnesses: [
        {
          declaration: fakeDeclaration({ id: 'fake-a' }),
          attempts: [
            {
              turns: [
                [
                  create({ prompt: 'a', model: 'review' }, { prompt: 'b', model: 'only' }),
                  ...answer('t'),
                ],
                answer('w'),
              ],
            },
            oneShot('a'),
          ],
        },
        { declaration: fakeDeclaration({ id: 'fake-b' }), attempts: [failsBeforeAck('invalid')] },
      ],
      config: { tools: [sessionTools] },
      table,
    });
    const events = await collect(agent.run({ input: 'x', model: exact() }));
    const answered = result(fakes[0]!);
    expect(answered.ok).toBe(true);
    expect(entries(answered.text)).toEqual([
      { session_id: childIds(logged)[0] },
      {
        error:
          'No session was created; fake-b m sent a request its harness rejected as invalid; create a new session.',
      },
    ]);
    expect(final(events)).toMatchObject({ type: 'done' });
  });

  it('a batch whose first item’s every harness is skipped returns [{ error }, { session_id }], logging harness.skipped{callId, item: 0}', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-10-05T00:00:00.000Z'));
    const until = '2026-10-05T02:00:00.000Z';
    const table: RoutingTable = {
      ...fakeTable,
      spent: {
        kind: 'text',
        cells: [{ harness: 'fake-b', model: 'm', effort: 'high', priority: 0 }],
      },
      fine: {
        kind: 'text',
        cells: [{ harness: 'fake-a', model: 'm', effort: 'high', priority: 0 }],
      },
    };
    trip('fake-b', 'subscription', until);
    const { agent, fakes, logged } = fakeSetup({
      harnesses: [
        {
          declaration: fakeDeclaration({ id: 'fake-a' }),
          attempts: [
            {
              turns: [
                [
                  create({ prompt: 'a', model: 'spent' }, { prompt: 'b', model: 'fine' }),
                  ...answer('t'),
                ],
                answer('w'),
              ],
            },
            oneShot('b'),
          ],
        },
        { declaration: fakeDeclaration({ id: 'fake-b' }), attempts: [] },
      ],
      config: { tools: [sessionTools] },
      table,
    });
    await collect(agent.run({ input: 'x', model: exact() }));
    const calling = ofType(logged, 'tool.calling')[0]!;
    expect(entries(result(fakes[0]!).text)).toEqual([
      {
        error: `No session was created; fake-b m hit its harness's usage limit, which resets at ${until}; create a new session.`,
      },
      { session_id: childIds(logged)[0] },
    ]);
    expect(ofType(logged, 'harness.skipped')).toEqual([
      expect.objectContaining({ harness: 'fake-b', until, callId: calling.callId, item: 0 }),
    ]);
    expect(fakes[1]!.callsOf('start')).toHaveLength(0);
    expect(ofType(logged, 'model.attempted').filter((e) => e.harness === 'fake-b')).toHaveLength(0);
  });

  it('judges each item alone: an exact model id beside a category is that item’s error, the first child started', async () => {
    const { agent, fake, logged } = fakeSetup({
      attempts: [
        {
          turns: [
            [
              create({ prompt: 'a', model: 'review' }, { prompt: 'b', model: exact() }),
              ...answer('t'),
            ],
            answer('w'),
          ],
        },
        oneShot('a'),
      ],
      config: { tools: [sessionTools] },
    });
    await collect(agent.run({ input: 'x', model: exact() }));
    const answered = result(fake);
    expect(answered.ok).toBe(true);
    expect(entries(answered.text)).toEqual([
      { session_id: childIds(logged)[0] },
      { error: 'session_create takes a category, not an exact model' },
    ]);
  });

  it('a batch whose only item is refused is a tool error with that line and no start', async () => {
    const { agent, fake } = fakeSetup({
      attempts: [{ turns: [[create({ prompt: 'b', model: exact() }), ...answer('t')]] }],
      config: { tools: [sessionTools] },
    });
    await collect(agent.run({ input: 'x', model: exact() }));
    const answered = result(fake);
    expect(answered.ok).toBe(false);
    expect(entries(answered.text)).toEqual([
      { error: 'session_create takes a category, not an exact model' },
    ]);
    expect(fake.callsOf('start')).toHaveLength(1);
  });

  it('describes entry N as the answer to item N', () => {
    const tool = sessionTools.tools.find((t) => t.name === 'session_create')!;
    expect(tool.description).toContain('entry N of sessions answers item N');
  });

  it('never returns a session_create pending when stop() is called', async () => {
    const { agent, fake, logged } = fakeSetup({
      attempts: [
        { turns: [[create({ prompt: 'a', model: 'review' }), ...answer('t')]] },
        { gate: 'manual', turns: [answer('never')] },
      ],
      config: { tools: [sessionTools] },
    });
    const run = agent.run({ input: 'x', model: exact() });
    const { done } = reading(run);
    await waitFor(() => fake.callsOf('start').length === 2, 'the child start');
    await run.stop({ timeoutMs: 0 });
    await done;
    expect(ofType(logged, 'tool.calling')).toHaveLength(1);
    expect(ofType(logged, 'tool.called')).toHaveLength(0);
    expect(fake.toolResults).toHaveLength(0);
  });
});

describe('statuses and sentences (D29 S3, S4)', () => {
  it('show only running, idle and error; an error row carries its sentence and no error_kind; an aborted turn shows idle', () => {
    const state = emptyState();
    state.terminal.set('e', { kind: 'auth', message: 'vendor text' });
    const plan = { model: 'review', tooling: 'full' as const, attempts: [] };
    const make = (id: string, active: boolean): SessionRun => {
      const session = new SessionRun(plan);
      session.sessionId = id;
      session.active = active;
      return session;
    };
    const view = (session: SessionRun) => sessionView(session, { state, caller: 'x', full: false });
    expect(view(make('r', true))).toMatchObject({ status: 'running' });
    expect(view(make('i', false))).toMatchObject({ status: 'idle' });
    const error = view(make('e', false));
    expect(error).toMatchObject({
      status: 'error',
      error: "Session e lost its harness's login; create a new session.",
    });
    expect(error).not.toHaveProperty('error_kind');
    const aborted = make('a', false);
    aborted.interrupted = true;
    expect(view(aborted)).toMatchObject({ status: 'idle' });
  });

  it('session_read’s description names the three statuses and that a stopped session shows idle', () => {
    const tool = sessionTools.tools.find((t) => t.name === 'session_read')!;
    expect(tool.description).toMatch(/running/);
    expect(tool.description).toMatch(/idle/);
    expect(tool.description).toMatch(/error/);
    expect(tool.description).toMatch(/stopped session shows idle/);
    expect(tool.description).not.toMatch(/ended|not started/);
  });
});
