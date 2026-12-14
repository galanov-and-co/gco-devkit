// A Pi session's release and the run's end: `close()` detaches the observer the session attached, once, and the
// run's one `Harness` is closed by the run's end, which reports a close that failed. On `createPiHarness({ open })`
// with a wrapped `Harness`, against the mock server.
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

const detaches = (calls: readonly string[]) => calls.filter((call) => call.startsWith('detach:'));

describe('a Pi session’s close and the run’s end', () => {
  it('after done, the run’s Harness is closed once and its session’s observer detached once', async () => {
    const server = serve([answering('hi', 'hello')]);
    const wrapped = wrappedPi(server.fetch);
    const { agent, logged } = mockAgent(wrapped.deps);
    const events = [];
    for await (const event of agent.run({ input: 'hi', model: PI, tooling: 'none' }))
      events.push(event);
    expect(events.at(-1)).toMatchObject({ type: 'done', text: 'hello' });
    expect(wrapped.open).toMatchObject({ now: 0, opened: 1, closed: 1 });
    expect(detaches(wrapped.calls)).toHaveLength(1);
    expect(logged.filter((event) => event.type === 'session.closeFailed')).toEqual([]);
  });

  it('a Harness.close() that rejects is reported once, by the run’s end, and the run still ends done', async () => {
    const server = serve([answering('hi', 'hello')]);
    const wrapped = wrappedPi(server.fetch);
    wrapped.closeError = new Error('the Harness would not close');
    const { agent, logged } = mockAgent(wrapped.deps);
    const events = [];
    for await (const event of agent.run({ input: 'hi', model: PI, tooling: 'none' }))
      events.push(event);
    expect(events.at(-1)).toMatchObject({ type: 'done', text: 'hello' });
    expect(logged.filter((event) => event.type === 'session.closeFailed')).toEqual([
      expect.objectContaining({ error: 'the Harness would not close' }),
    ]);
    expect(wrapped.open).toMatchObject({ now: 0, opened: 1, closed: 1 });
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
    expect(detaches(wrapped.calls)).toHaveLength(1);
    // The model was not asked again: the call never returned.
    expect(server.requests).toHaveLength(1);
  });

  it('two sessions share one Harness: their closes leave it open, and the run’s end closes it', async () => {
    const server = serve([refusing('one'), refusing('two')]);
    const wrapped = wrappedPi(server.fetch);
    const harness = createPiHarness(wrapped.deps)({ runId: 'r1' });
    const first = reading(harness.start(specOf(), 'one'));
    const second = reading(harness.start(specOf(), 'two'));
    await Promise.all([first.ended, second.ended]);
    await first.session.close();
    await second.session.close();
    expect(wrapped.open).toMatchObject({ now: 1, opened: 1, closed: 0 });
    await harness.end?.();
    expect(wrapped.open).toMatchObject({ now: 0, opened: 1, closed: 1 });
    // Each session detached the observer it attached, once; a second close() of a session is the first's.
    expect(detaches(wrapped.calls).sort()).toEqual(
      [first, second]
        .map((read) => `detach:${(read.events[0] as { sessionId: string }).sessionId}`)
        .sort(),
    );
    await first.session.close();
    expect(detaches(wrapped.calls)).toHaveLength(2);
  });

  it('after a kill with two sessions in flight, every abort crossed the background boundary and the end closes the Harness', async () => {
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
    await Promise.all([first.session.close(), second.session.close()]);
    await harness.end?.();
    expect(wrapped.open).toMatchObject({ now: 0, opened: 1, closed: 1 });
    expect(new Set(detaches(wrapped.calls)).size).toBe(2);
    expect(
      wrapped.aborts.every((options) => (options as { background?: boolean }).background),
    ).toBe(true);
  });

  it('a retry’s start resumes the conversation on the same Harness, with no second opening', async () => {
    const server = serve([refusing('one'), refusing('one')]);
    const wrapped = wrappedPi(server.fetch);
    const harness = createPiHarness(wrapped.deps)({ runId: 'r1' });
    const first = reading(harness.start(specOf(), 'one'));
    await first.ended;
    await first.session.close();
    const [acknowledged] = first.events;
    const id = (acknowledged as { sessionId: string }).sessionId;
    const retried = reading(harness.start(specOf({ resumeId: id }), 'again'));
    await retried.ended;
    expect(retried.events[0]).toEqual({ type: 'acknowledged', sessionId: id });
    await retried.session.close();
    await harness.end?.();
    expect(wrapped.open).toMatchObject({ now: 0, opened: 1, closed: 1 });
    expect(server.requests).toHaveLength(2);
  });

  it('an opening that failed is tried again by the next start, and the run’s end closes only what opened', async () => {
    const server = serve([refusing('one')]);
    const wrapped = wrappedPi(server.fetch);
    let refuse = true;
    const harness = createPiHarness({
      ...wrapped.deps,
      open: (...args) => {
        if (!refuse) return wrapped.deps.open(...args);
        refuse = false;
        return Promise.reject(new Error('the storage would not open'));
      },
    })({ runId: 'r1' });
    const failed = reading(harness.start(specOf(), 'one'));
    await failed.ended;
    expect(failed.events).toMatchObject([
      {
        type: 'error',
        error: { kind: 'unknown', message: expect.stringContaining('would not open') as unknown },
      },
    ]);
    await failed.session.close();
    const next = reading(harness.start(specOf(), 'one'));
    await next.ended;
    expect(next.events[0]).toMatchObject({ type: 'acknowledged' });
    await next.session.close();
    await harness.end?.();
    expect(wrapped.open).toMatchObject({ now: 0, opened: 1, closed: 1 });
  });

  it('on a one-cell exact model, an abort() rejection at the first start ends the run error with nothing to detach', async () => {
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
    expect(detaches(wrapped.calls)).toEqual([]);
    expect(logged.filter((event) => event.type === 'session.closeFailed')).toEqual([]);
    expect(wrapped.open).toMatchObject({ now: 0, opened: 1, closed: 1 });
    expect(server.requests).toEqual([]);
  });
});
