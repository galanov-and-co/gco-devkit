import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { resetBreaker, skippedUntil, trip } from '../../src/breaker.js';
import type { RoutingTable } from '../../src/contracts.js';
import { LIMIT_COOLDOWN_MS } from '../../src/declarations/defaults.js';
import type { RunStreamEvent } from '../../src/events.js';
import { onEvent } from '../../src/log.js';
import { fakeDeclaration } from '../../src/testing/harness.js';
import {
  failsBeforeAck,
  oneShot,
  type FakeAttempt,
  type FakeStep,
} from '../../src/testing/script.js';
import { sessionTools } from '../../src/tools/presets.js';
import { collect, fakeSetup, final, reading, waitFor } from '../fake/agent.js';

const NOW = new Date('2026-10-03T10:00:00.000Z');
const RESET = '2026-10-03T12:00:00.000Z';

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
});
afterEach(() => {
  resetBreaker();
  vi.useRealTimers();
});

const attempted = (events: RunStreamEvent[]) =>
  events.flatMap((e) => (e.type === 'model.attempted' ? [`${e.harness}:${e.outcome}`] : []));
const skipped = (events: RunStreamEvent[]) =>
  events.filter(
    (e): e is Extract<RunStreamEvent, { type: 'harness.skipped' }> => e.type === 'harness.skipped',
  );

/** A fresh agent with fake-a then fake-b on `review`: the breaker is process-wide, so each is a new agent. */
const twoCells = (a: FakeAttempt[], b: FakeAttempt[] = [oneShot('b')]) =>
  fakeSetup({
    harnesses: [
      { declaration: fakeDeclaration({ id: 'fake-a' }), attempts: a },
      { declaration: fakeDeclaration({ id: 'fake-b' }), attempts: b },
    ],
  });

describe('the breaker (RFC §10, D19)', () => {
  it('skips a subscription that hit a limit with resetsAt, for every agent in the process, until then', async () => {
    const first = twoCells([failsBeforeAck('limit', { resetsAt: RESET })]);
    expect(attempted(await collect(first.agent.run({ input: 'x', model: 'review' })))).toEqual([
      'fake-a:error',
      'fake-b:ok',
    ]);

    const second = twoCells([oneShot('a')]);
    const events = await collect(second.agent.run({ input: 'x', model: 'review' }));
    expect(skipped(events)).toEqual([
      expect.objectContaining({
        type: 'harness.skipped',
        harness: 'fake-a',
        access: 'subscription',
        until: RESET,
      }),
    ]);
    expect(attempted(events)).toEqual(['fake-b:ok']);
    expect(second.fakes[0]?.callsOf('start')).toHaveLength(0);
  });

  it('no longer skips once the clock passes until', async () => {
    const first = twoCells([failsBeforeAck('limit', { resetsAt: RESET })]);
    await collect(first.agent.run({ input: 'x', model: 'review' }));
    vi.setSystemTime(new Date(Date.parse(RESET) - 1));
    expect(skippedUntil('fake-a', 'subscription')).toBe(RESET);
    vi.setSystemTime(new Date(RESET));
    const later = twoCells([oneShot('a')]);
    const events = await collect(later.agent.run({ input: 'x', model: 'review' }));
    expect(skipped(events)).toEqual([]);
    expect(attempted(events)).toEqual(['fake-a:ok']);
  });

  it('skips a subscription limit with no resetsAt for exactly LIMIT_COOLDOWN_MS from the failure (D29 S9)', async () => {
    const first = twoCells([failsBeforeAck('limit')]);
    await collect(first.agent.run({ input: 'x', model: 'review' }));
    const until = new Date(NOW.getTime() + LIMIT_COOLDOWN_MS).toISOString();
    vi.setSystemTime(new Date(NOW.getTime() + 3_599_999));
    expect(skippedUntil('fake-a', 'subscription')).toBe(until);
    vi.setSystemTime(new Date(NOW.getTime() + 3_600_000));
    expect(skippedUntil('fake-a', 'subscription')).toBeUndefined();
    trip('fake-a', 'subscription', undefined);
    expect(skippedUntil('fake-a', 'subscription')).toBe(
      new Date(NOW.getTime() + 2 * LIMIT_COOLDOWN_MS).toISOString(),
    );
  });

  it('trips on a limit after the acknowledgement as on one before it (D29 S9)', async () => {
    const after = twoCells([
      { turns: [[{ type: 'acknowledged' }, { type: 'error', kind: 'limit', resetsAt: RESET }]] },
    ]);
    expect(final(await collect(after.agent.run({ input: 'x', model: 'review' })))).toMatchObject({
      kind: 'limit',
    });
    expect(skippedUntil('fake-a', 'subscription')).toBe(RESET);
    resetBreaker();
    const noReset = twoCells([
      { turns: [[{ type: 'acknowledged' }, { type: 'error', kind: 'limit' }]] },
    ]);
    await collect(noReset.agent.run({ input: 'x', model: 'review' }));
    expect(skippedUntil('fake-a', 'subscription')).toBe(
      new Date(NOW.getTime() + LIMIT_COOLDOWN_MS).toISOString(),
    );
  });

  it('skips nothing for an API-key limit, with resetsAt or not', async () => {
    const table: RoutingTable = {
      paid: {
        kind: 'text',
        cells: [{ harness: 'fake-k', model: 'm', effort: 'low', priority: 0 }],
      },
    };
    const keyed = (attempts: FakeAttempt[]) =>
      fakeSetup({
        harnesses: [
          {
            declaration: fakeDeclaration({
              id: 'fake-k',
              auth: ['apiKey'],
              textProtocols: ['openai-chat'],
            }),
            attempts,
            auth: { provider: 'test', apiKey: 'test-key' },
          },
        ],
        table,
      });
    const first = keyed([failsBeforeAck('limit', { resetsAt: RESET })]);
    expect(final(await collect(first.agent.run({ input: 'x', model: 'paid' })))).toMatchObject({
      kind: 'limit',
    });
    const second = keyed([oneShot('k')]);
    expect(attempted(await collect(second.agent.run({ input: 'x', model: 'paid' })))).toEqual([
      'fake-k:ok',
    ]);
    trip('fake-k', 'apiKey', RESET);
    expect(skippedUntil('fake-k', 'apiKey')).toBeUndefined();
  });

  it('keeps the later of two reset times, and skips an unparseable one for LIMIT_COOLDOWN_MS, as one with none', () => {
    trip('h', 'subscription', RESET);
    trip('h', 'subscription', '2026-10-03T11:00:00.000Z');
    trip('h', 'subscription', 'not a date');
    trip('g', 'subscription', 'not a date');
    expect(skippedUntil('h', 'subscription')).toBe(RESET);
    expect(skippedUntil('g', 'subscription')).toBe(
      new Date(NOW.getTime() + LIMIT_COOLDOWN_MS).toISOString(),
    );
  });

  it('every cell skipped gives error limit with each reset time, and no attempt', async () => {
    const resetB = '2026-10-03T13:00:00.000Z';
    trip('fake-a', 'subscription', RESET);
    trip('fake-b', 'subscription', resetB);
    const { agent, fakes } = twoCells([oneShot('a')]);
    const events = await collect(agent.run({ input: 'x', model: 'review' }));
    expect(attempted(events)).toEqual([]);
    expect(fakes.flatMap((f) => f.callsOf('start'))).toHaveLength(0);
    expect(final(events)).toEqual({
      type: 'error',
      kind: 'limit',
      message: `every harness for this call is skipped until its limit resets: fake-a until ${RESET}, fake-b until ${resetB}`,
      attempts: [],
      resets: [
        { harness: 'fake-a', until: RESET },
        { harness: 'fake-b', until: resetB },
      ],
    });
  });

  it('two skipped cells on one harness give that harness one reset entry, though each skip is logged', async () => {
    trip('fake-a', 'subscription', RESET);
    const { agent } = fakeSetup({
      harnesses: [{ declaration: fakeDeclaration({ id: 'fake-a' }), attempts: [oneShot('a')] }],
      table: {
        twice: {
          kind: 'text',
          cells: [
            { harness: 'fake-a', model: 'model-1', effort: 'low', priority: 0 },
            { harness: 'fake-a', model: 'model-2', effort: 'low', priority: 1 },
          ],
        },
      },
    });
    const events = await collect(agent.run({ input: 'x', model: 'twice' }));
    expect(skipped(events)).toHaveLength(2);
    expect(final(events)).toMatchObject({
      type: 'error',
      kind: 'limit',
      message: `every harness for this call is skipped until its limit resets: fake-a until ${RESET}`,
      resets: [{ harness: 'fake-a', until: RESET }],
    });
  });

  it('a harness skipped twice, its limit moved later between the two, is named once with the later reset time', async () => {
    const LATER = '2026-10-03T15:00:00.000Z';
    trip('fake-a', 'subscription', RESET);
    let seen = 0;
    const { agent } = fakeSetup({
      harnesses: [{ declaration: fakeDeclaration({ id: 'fake-a' }), attempts: [oneShot('a')] }],
      table: {
        twice: {
          kind: 'text',
          cells: [
            { harness: 'fake-a', model: 'model-1', effort: 'low', priority: 0 },
            { harness: 'fake-a', model: 'model-2', effort: 'low', priority: 1 },
          ],
        },
      },
      config: {
        eventLog: [
          onEvent((event) => {
            if (event.type === 'harness.skipped' && (seen += 1) === 1)
              trip('fake-a', 'subscription', LATER);
          }),
        ],
      },
    });
    const events = await collect(agent.run({ input: 'x', model: 'twice' }));
    expect(skipped(events).map((event) => event.until)).toEqual([RESET, LATER]);
    expect(final(events)).toMatchObject({
      type: 'error',
      kind: 'limit',
      message: `every harness for this call is skipped until its limit resets: fake-a until ${LATER}`,
      resets: [{ harness: 'fake-a', until: LATER }],
    });
  });
});

describe('resets on the final error of a run with more than one session (RFC §10)', () => {
  const RESET_CHILD = '2026-10-03T13:00:00.000Z';

  /**
   * The top session skips fake-x and runs on fake-a; the child it creates skips fake-b and runs on fake-c. So the top
   * session's own skips and the run's differ by one harness.
   */
  const parentAndChild = (afterCreate: FakeStep) => {
    trip('fake-x', 'subscription', RESET);
    trip('fake-b', 'subscription', RESET_CHILD);
    const create: FakeStep = {
      type: 'toolCall',
      name: 'session_create',
      args: { sessions: [{ prompt: 'child', model: 'help' }] },
    };
    return fakeSetup({
      harnesses: [
        { declaration: fakeDeclaration({ id: 'fake-x' }), attempts: [] },
        {
          declaration: fakeDeclaration({ id: 'fake-a' }),
          attempts: [{ turns: [[create, afterCreate]] }],
        },
        { declaration: fakeDeclaration({ id: 'fake-b' }), attempts: [] },
        {
          declaration: fakeDeclaration({ id: 'fake-c' }),
          attempts: [{ turns: [[{ type: 'text', delta: 'working' }, { type: 'hold' }]] }],
        },
      ],
      table: {
        lead: {
          kind: 'text',
          cells: [
            { harness: 'fake-x', model: 'model-x', effort: 'low', priority: 0 },
            { harness: 'fake-a', model: 'model-a', effort: 'low', priority: 1 },
          ],
        },
        help: {
          kind: 'text',
          cells: [
            { harness: 'fake-b', model: 'model-b', effort: 'low', priority: 0 },
            { harness: 'fake-c', model: 'model-c', effort: 'low', priority: 1 },
          ],
        },
      },
      config: { tools: [sessionTools] },
    });
  };

  /** Each skip with whose it is: a fresh child's names its creator's `session_create` call, the top session's none. */
  const skippedFor = (events: RunStreamEvent[]) =>
    skipped(events).map((event) => [event.harness, event.callId === undefined ? 'top' : 'child']);

  it('the top session’s own error carries its own skips, a skip of its child’s cell left out', async () => {
    const { agent } = parentAndChild({ type: 'error', kind: 'refusal', message: 'no' });
    const events = await collect(agent.run({ input: 'x', model: 'lead' }));
    expect(skippedFor(events)).toEqual([
      ['fake-x', 'top'],
      ['fake-b', 'child'],
    ]);
    expect(attempted(events)).toEqual(['fake-a:ok', 'fake-c:ok']);
    expect(final(events)).toMatchObject({
      type: 'error',
      kind: 'refusal',
      message: 'no',
      resets: [{ harness: 'fake-x', until: RESET }],
    });
  });

  it('a stop carries every session’s skips, the child’s with the top session’s', async () => {
    const { agent, logged } = parentAndChild({ type: 'hold' });
    const run = agent.run({ input: 'x', model: 'lead' });
    const reader = reading(run);
    await waitFor(
      () => logged.filter((event) => event.type === 'session.created').length === 2,
      'the child to be acknowledged',
    );
    await run.stop();
    await reader.done;
    expect(skippedFor(reader.events)).toEqual([
      ['fake-x', 'top'],
      ['fake-b', 'child'],
    ]);
    expect(final(reader.events)).toMatchObject({
      type: 'error',
      kind: 'aborted',
      resets: [
        { harness: 'fake-x', until: RESET },
        { harness: 'fake-b', until: RESET_CHILD },
      ],
    });
  });
});
