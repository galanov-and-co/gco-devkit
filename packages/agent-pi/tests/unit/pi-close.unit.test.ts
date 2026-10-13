// A Pi session's release (D20): `close()` stops the stream the session attached, once, and the run's `Harness` is
// closed once every session on it has closed. On `createPiHarness({ open })` with a wrapped `Harness`, against the
// mock server.
import { afterEach, describe, expect, it } from 'vitest';

import { defineTool } from '../../../agent/src/tools/presets.js';
import {
  piServer,
  type PiFrame,
  type PiReplay,
} from '../../../agent/tests/contract/replay/pi-server.js';
import { createPiHarness } from '../../src/adapter.server.js';
import {
  answering,
  calling,
  hanging,
  mockAgent,
  openPi,
  PI,
  reading,
  refusing,
  specOf,
} from '../fake/pi-mock.js';
import { gate, wrappedPi } from '../fake/pi-wrapped.js';

const replays: PiReplay[] = [];
const serve = (frames: PiFrame[]): PiReplay => {
  const replay = piServer({ name: 'mock', frames });
  replays.push(replay);
  return replay;
};

afterEach(async () => {
  for (const replay of replays.splice(0)) await replay.close();
});

async function received(replay: PiReplay, count: number): Promise<void> {
  while (replay.requests.length < count) await new Promise((resolve) => setTimeout(resolve, 5));
}

const stops = (calls: readonly string[]) => calls.filter((call) => call.startsWith('stop:'));

describe('a Pi session’s close (D20)', () => {
  it('after done, the run’s Harness is closed and its session’s stream stopped once', async () => {
    const server = serve([answering('hi', 'hello')]);
    const wrapped = wrappedPi(server.fetch);
    const { agent, logged } = mockAgent(wrapped.deps);
    const events = [];
    for await (const event of agent.run({ input: 'hi', model: PI, tooling: 'none' }))
      events.push(event);
    expect(events.at(-1)).toMatchObject({ type: 'done', text: 'hello' });
    expect(wrapped.open).toMatchObject({ now: 0, opened: 1, closed: 1 });
    expect(stops(wrapped.calls)).toHaveLength(1);
    expect(logged.filter((event) => event.type === 'session.closeFailed')).toEqual([]);
  });

  it('a Harness.close() that rejects is logged once, as its session’s close failure, and the run still ends done', async () => {
    const server = serve([answering('hi', 'hello')]);
    const { agent, logged } = mockAgent({
      fetch: server.fetch,
      open: async (...args) => {
        const harness = await openPi(...args);
        const close = harness.close.bind(harness);
        harness.close = async (context) => {
          await close(context);
          throw new Error('the Harness would not close');
        };
        return harness;
      },
    });
    const events = [];
    for await (const event of agent.run({ input: 'hi', model: PI, tooling: 'none' }))
      events.push(event);
    expect(events.at(-1)).toMatchObject({ type: 'done', text: 'hello' });
    const failed = logged.filter((event) => event.type === 'session.closeFailed');
    expect(failed).toEqual([
      expect.objectContaining({
        sessionId: expect.any(String) as unknown,
        error: 'the Harness would not close',
      }),
    ]);
  });

  it('with a tool whose handler never resolves, run.kill() gives aborted and the Harness is closed', async () => {
    let called: () => void = () => undefined;
    const reached = new Promise<void>((resolve) => (called = resolve));
    const stuck = defineTool({
      name: 'stuck',
      description: 'Never returns.',
      input: { type: 'object' },
      handler: () => {
        called();
        return new Promise<string>(() => undefined);
      },
    });
    const server = serve([calling('hi', 'stuck', {})]);
    const wrapped = wrappedPi(server.fetch);
    const { agent } = mockAgent(wrapped.deps, { tools: [stuck] });
    const run = agent.run({ input: 'hi', model: PI, tooling: 'builtin' });
    const events: unknown[] = [];
    const read = (async () => {
      for await (const event of run) events.push(event);
    })();
    await reached;
    await run.kill();
    await read;
    expect(events.at(-1)).toMatchObject({ type: 'error', kind: 'aborted' });
    expect(wrapped.open).toMatchObject({ now: 0, opened: 1, closed: 1 });
    expect(stops(wrapped.calls)).toHaveLength(1);
    // The model was not asked again: the call never returned.
    expect(server.requests).toHaveLength(1);
  });

  it('with two sessions, closing the first leaves the Harness open and closing the second closes it', async () => {
    const server = serve([refusing('one'), refusing('two')]);
    const wrapped = wrappedPi(server.fetch);
    const harness = createPiHarness(wrapped.deps)({ runId: 'r1' });
    const first = reading(harness.start(specOf(), 'one'));
    const second = reading(harness.start(specOf(), 'two'));
    await Promise.all([first.ended, second.ended]);
    expect(wrapped.open).toMatchObject({ now: 1, opened: 1 });
    await first.session.close();
    expect(wrapped.open).toMatchObject({ now: 1, closed: 0 });
    await second.session.close();
    expect(wrapped.open).toMatchObject({ now: 0, opened: 1, closed: 1 });
    await harness.end?.();
    // Each session stopped the stream it attached, once.
    expect(stops(wrapped.calls).sort()).toEqual(
      [first, second]
        .map((read) => `stop:${(read.events[0] as { sessionId: string }).sessionId}`)
        .sort(),
    );
    // A second close() of a session is the first's.
    await first.session.close();
    expect(stops(wrapped.calls)).toHaveLength(2);
    expect(wrapped.open.closed).toBe(1);
  });

  it('after a kill with two sessions in flight, each killed session’s close() counts and the Harness is closed', async () => {
    const server = serve([hanging('one'), hanging('two')]);
    const wrapped = wrappedPi(server.fetch);
    const harness = createPiHarness(wrapped.deps)({ runId: 'r1' });
    const first = reading(harness.start(specOf(), 'one'));
    const second = reading(harness.start(specOf(), 'two'));
    await received(server, 2);
    first.session.kill();
    second.session.kill();
    await Promise.all([first.ended, second.ended]);
    expect(first.events.at(-1)).toMatchObject({ type: 'error', error: { kind: 'aborted' } });
    expect(second.events.at(-1)).toMatchObject({ type: 'error', error: { kind: 'aborted' } });
    await first.session.close();
    expect(wrapped.open.now).toBe(1);
    await second.session.close();
    expect(wrapped.open).toMatchObject({ now: 0, closed: 1 });
    await harness.end?.();
    // A killed session stops its stream exactly once too, and every abort crossed the background boundary.
    expect(stops(wrapped.calls)).toHaveLength(2);
    expect(new Set(stops(wrapped.calls)).size).toBe(2);
    expect(
      wrapped.aborts.every((options) => (options as { background?: boolean }).background),
    ).toBe(true);
  });

  it('a later start reopens the Harness a closed session left closed', async () => {
    const server = serve([refusing('one'), refusing('one')]);
    const wrapped = wrappedPi(server.fetch);
    const harness = createPiHarness(wrapped.deps)({ runId: 'r1' });
    const first = reading(harness.start(specOf(), 'one'));
    await first.ended;
    await first.session.close();
    expect(wrapped.open).toMatchObject({ now: 0, opened: 1, closed: 1 });
    const [acknowledged] = first.events;
    const id = (acknowledged as { sessionId: string }).sessionId;
    // The retry's start: the same conversation, on the storage the first opening used.
    const retried = reading(harness.start(specOf({ resumeId: id }), 'again'));
    await retried.ended;
    expect(retried.events[0]).toEqual({ type: 'acknowledged', sessionId: id });
    await retried.session.close();
    await harness.end?.();
    expect(wrapped.open).toMatchObject({ now: 0, opened: 2, closed: 2 });
    expect(server.requests).toHaveLength(2);
  });

  it('on a one-cell exact model, an abort() rejection at the first start ends the run error with nothing to stop', async () => {
    const server = serve([refusing('hi')]);
    const wrapped = wrappedPi(server.fetch);
    wrapped.abortGate = gate();
    wrapped.abortGate.reject(new Error('the abort was refused'));
    const { agent, logged } = mockAgent(wrapped.deps);
    const events = [];
    for await (const event of agent.run({ input: 'hi', model: PI, tooling: 'none' }))
      events.push(event);
    expect(events.at(-1)).toMatchObject({ type: 'error' });
    // Before its acknowledgement: no session was created.
    expect(logged.filter((event) => event.type === 'session.created')).toEqual([]);
    expect(logged.filter((event) => event.type === 'model.attempted')).toMatchObject([
      { outcome: 'error' },
    ]);
    expect(stops(wrapped.calls)).toEqual([]);
    expect(logged.filter((event) => event.type === 'session.closeFailed')).toEqual([]);
    expect(wrapped.open).toMatchObject({ now: 0, opened: 1, closed: 1 });
    expect(server.requests).toEqual([]);
  });
});
