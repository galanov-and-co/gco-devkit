// Harness.end() (D16, D29 Phase 4 execution): once per harness the run created, after every close() has settled and
// before the final event, on every outcome.
import { afterEach, describe, expect, it } from 'vitest';

import type { Run } from '../../src/agent.js';
import { resetBreaker } from '../../src/breaker.js';
import type { RunStreamEvent } from '../../src/events.js';
import { fakeDeclaration } from '../../src/testing/harness.js';
import { failsBeforeAck, oneShot, type FakeAttempt } from '../../src/testing/script.js';
import {
  collect,
  exact,
  fakeSetup,
  final,
  ofType,
  reading,
  types,
  waitFor,
} from '../fake/agent.js';

afterEach(() => resetBreaker());

const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 20));

const holding: FakeAttempt = { turns: [[{ type: 'text', delta: 'working' }, { type: 'hold' }]] };

type Outcome = 'done' | 'error' | 'stopped' | 'killed';

const attemptFor = (outcome: Outcome): FakeAttempt => {
  if (outcome === 'done') return { ...oneShot('x'), close: { delayMs: 30 } };
  if (outcome === 'error') {
    return {
      turns: [
        [
          { type: 'text', delta: 'x' },
          { type: 'error', kind: 'invalid' },
        ],
      ],
      close: { delayMs: 30 },
    };
  }
  return { ...holding, close: { delayMs: 30 } };
};

async function runTo(
  outcome: Outcome,
  run: Run,
  started: () => boolean,
): Promise<RunStreamEvent[]> {
  if (outcome === 'done' || outcome === 'error') return collect(run);
  const reader = reading(run);
  await waitFor(started, 'the turn to start');
  await (outcome === 'stopped' ? run.stop({ timeoutMs: 20 }) : run.kill());
  await reader.done;
  return reader.events;
}

describe('Harness.end() (D16, D29)', () => {
  it.each<Outcome>(['done', 'error', 'stopped', 'killed'])(
    'a run ending %s calls end() once, after run.stopped and every close() has settled, before the final event',
    async (outcome) => {
      const setup = fakeSetup({ attempts: [attemptFor(outcome)], end: { delayMs: 40 } });
      let closedAt = -1;
      const order: string[] = [];
      const run = setup.agent.run({ input: 'x', model: exact() });
      const events = await runTo(outcome, run, () =>
        setup.logged.some((event) => event.type === 'turn.started'),
      );
      closedAt = setup.timeline.indexOf('fake-a:close#0');
      order.push(...setup.timeline);
      expect(ofType(events, 'run.stopped')[0]).toMatchObject({ outcome });
      expect(setup.fake.ends).toBe(1);
      const ended = order.indexOf('fake-a:end');
      expect(ended).toBeGreaterThan(order.indexOf('run.stopped'));
      expect(ended).toBeGreaterThan(closedAt);
      expect(closedAt).toBeGreaterThan(-1);
    },
  );

  it('starts end() only once close() has settled, and yields the final event only once end() has', async () => {
    let closeNow = (): void => undefined;
    let endNow = (): void => undefined;
    const closed = new Promise<void>((resolve) => (closeNow = resolve));
    const ended = new Promise<void>((resolve) => (endNow = resolve));
    const setup = fakeSetup({
      attempts: [{ ...oneShot('x'), close: { after: closed } }],
      end: { after: ended },
    });
    const reader = reading(setup.agent.run({ input: 'x', model: exact() }));
    await waitFor(() => setup.fake.callsOf('close').length === 1, 'close() to be called');
    await flush();
    expect(setup.fake.ends).toBe(0);
    closeNow();
    await waitFor(() => setup.fake.ends === 1, 'end() to be called');
    await flush();
    expect(reader.events.some((event) => event.type === 'done')).toBe(false);
    endNow();
    await reader.done;
    expect(final(reader.events)).toMatchObject({ type: 'done' });
  });

  it('calls end() once per harness the run created, and not on one it never started', async () => {
    const setup = fakeSetup({
      harnesses: [
        { declaration: fakeDeclaration({ id: 'fake-a' }), attempts: [failsBeforeAck('transient')] },
        { declaration: fakeDeclaration({ id: 'fake-b' }), attempts: [oneShot('ok')] },
        { declaration: fakeDeclaration({ id: 'fake-c' }), attempts: [oneShot('never')] },
      ],
    });
    const events = await collect(setup.agent.run({ input: 'x', model: 'review' }));
    expect(final(events)).toMatchObject({ type: 'done' });
    expect(setup.fakes.map((fake) => fake.ends)).toEqual([1, 1, 0]);
  });

  it('logs a rejecting end() as session.closeFailed with no origin, and still ends done', async () => {
    const setup = fakeSetup({ attempts: [oneShot('x')], end: { reject: 'removal failed' } });
    const events = await collect(setup.agent.run({ input: 'x', model: exact() }));
    expect(types(events).slice(-3)).toEqual(['run.stopped', 'session.closeFailed', 'done']);
    expect(ofType(events, 'session.closeFailed')[0]).toEqual(
      expect.objectContaining({ type: 'session.closeFailed', error: 'removal failed' }),
    );
    const failed = ofType(events, 'session.closeFailed')[0] as unknown as Record<string, unknown>;
    expect(failed['sessionId']).toBeUndefined();
    expect(failed['callId']).toBeUndefined();
  });

  it('runs to done on a harness with no end()', async () => {
    const setup = fakeSetup({ attempts: [oneShot('x')], end: false });
    const events = await collect(setup.agent.run({ input: 'x', model: exact() }));
    expect(final(events)).toMatchObject({ type: 'done', text: 'x' });
  });
});
