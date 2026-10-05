// Continue, and a stop before the first turn, on the real `pi-durable` `Harness` against the mock server (W9, D4,
// D20): a run storage copied while its requests were in flight is what a killed process leaves; a start on it aborts
// every stored conversation before anything is submitted, so no placed request is sent a second time.
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import type { HarnessContext } from '../../src/contracts.js';
import { createPiHarness } from '../../src/harnesses/pi/adapter.js';
import { piServer, type PiFrame, type PiReplay } from '../contract/replay/pi-server.js';
import {
  hanging,
  openPi,
  reading,
  refusing,
  specOf,
  usersOf,
  type Reading,
} from '../fake/pi-mock.js';
import { gate, wrappedPi, type Wrapped } from '../fake/pi-wrapped.js';

const flush = () => new Promise((resolve) => setImmediate(resolve));

const replays: PiReplay[] = [];
const dirs: string[] = [];
const serve = (frames: PiFrame[]): PiReplay => {
  const replay = piServer({ name: 'mock', frames });
  replays.push(replay);
  return replay;
};
const tempDir = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'agent-pi-continue-'));
  dirs.push(dir);
  return dir;
};

afterEach(async () => {
  for (const replay of replays.splice(0)) await replay.close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** Resolves once `replay` has received `count` requests. */
async function received(replay: PiReplay, count: number): Promise<void> {
  while (replay.requests.length < count) await new Promise((resolve) => setTimeout(resolve, 5));
}

interface Crashed {
  /** The run's context on the copied storage. */
  readonly context: HarnessContext;
  /** Each placed input's conversation id. */
  readonly ids: Readonly<Record<string, string>>;
}

/**
 * A run storage as a killed process leaves it: one conversation per input, each with its request placed and in
 * flight when the storage was copied. The sessions that made it are killed afterwards, on their own storage.
 */
async function crashed(...inputs: string[]): Promise<Crashed> {
  const logDir = tempDir();
  const server = serve(inputs.map((input) => hanging(input)));
  const harness = createPiHarness({ open: openPi, fetch: server.fetch })({ runId: 'r1', logDir });
  const sessions = inputs.map((input) => reading(harness.start(specOf(), input)));
  const acknowledged = await Promise.all(sessions.map((session) => session.next('acknowledged')));
  await received(server, inputs.length);
  const copy = tempDir();
  cpSync(logDir, copy, { recursive: true });
  for (const { session } of sessions) session.kill();
  await Promise.all(sessions.map(({ session }) => session.close()));
  await harness.end?.();
  return {
    context: { runId: 'r1', logDir: copy },
    ids: Object.fromEntries(
      inputs.map((input, i) => [input, (acknowledged[i] as { sessionId: string }).sessionId]),
    ),
  };
}

/** The requests a server received, each as its conversation's first user message and its last. */
const sent = (server: PiReplay): [string, string][] =>
  server.requests.map((request) => {
    const users = usersOf(request.body);
    return [users[0]!, users.at(-1)!];
  });

async function finish(...sessions: Reading[]): Promise<void> {
  await Promise.all(sessions.map((session) => session.ended));
  await Promise.all(sessions.map((session) => session.session.close()));
}

describe('continue on Pi (W9, D4)', () => {
  it('a continued run that wakes one of two killed conversations sends the other nothing', async () => {
    const { context, ids } = await crashed('placed A', 'placed B');
    const server = serve([refusing('placed A')]);
    const wrapped = wrappedPi(server.fetch);
    const harness = createPiHarness(wrapped.deps)(context);
    const woken = reading(harness.start(specOf({ resumeId: ids['placed A']! }), 'wake A'));
    await finish(woken);
    await harness.end?.();
    // One request, the woken conversation's, carrying its wake input: B's placed request was never sent again.
    expect(sent(server)).toEqual([['placed A', 'wake A']]);
    expect(usersOf(server.requests[0]!.body)).toEqual(['placed A', 'wake A']);
    // Both stored conversations were aborted, with their background work, before anything was submitted.
    expect(wrapped.aborts).toEqual([{ background: true }, { background: true }]);
    const submit = wrapped.calls.indexOf(`submit:${ids['placed A']!}`);
    for (const id of Object.values(ids)) {
      expect(wrapped.calls.indexOf(`aborted:${id}`)).toBeGreaterThanOrEqual(0);
      expect(wrapped.calls.indexOf(`aborted:${id}`)).toBeLessThan(submit);
    }
  });

  it('two killed sessions woken at once get exactly one request each, carrying its wake input', async () => {
    const { context, ids } = await crashed('placed A', 'placed B');
    const server = serve([refusing('placed A'), refusing('placed B')]);
    const wrapped = wrappedPi(server.fetch);
    const harness = createPiHarness(wrapped.deps)(context);
    const a = reading(harness.start(specOf({ resumeId: ids['placed A']! }), 'wake A'));
    const b = reading(harness.start(specOf({ resumeId: ids['placed B']! }), 'wake B'));
    await finish(a, b);
    await harness.end?.();
    expect(sent(server).sort()).toEqual([
      ['placed A', 'wake A'],
      ['placed B', 'wake B'],
    ]);
    // One pass for the opening, made by its first start: each conversation aborted once.
    expect(wrapped.calls.filter((call) => call === 'inspect')).toHaveLength(1);
    expect(wrapped.aborts).toEqual([{ background: true }, { background: true }]);
  });

  it('a session woken by a later message re-sends no placed request', async () => {
    const { context, ids } = await crashed('placed A', 'placed B');
    const server = serve([refusing('placed A'), refusing('placed B')]);
    const harness = createPiHarness({ open: openPi, fetch: server.fetch })(context);
    const a = reading(harness.start(specOf({ resumeId: ids['placed A']! }), 'wake A'));
    await a.ended;
    expect(sent(server)).toEqual([['placed A', 'wake A']]);
    // B is woken only now, after A's turn ended: its one request carries the wake.
    const b = reading(harness.start(specOf({ resumeId: ids['placed B']! }), 'a later message'));
    await finish(a, b);
    await harness.end?.();
    expect(sent(server)).toEqual([
      ['placed A', 'wake A'],
      ['placed B', 'a later message'],
    ]);
  });

  it('control: opened without the abort pass, the stored conversation’s placed request is sent again', async () => {
    const { context, ids } = await crashed('placed A', 'placed B');
    const server = serve([refusing('placed A'), refusing('placed B')]);
    const { Harness } = await import('@earendil-works/pi-durable');
    const { openNodeJsonlStorage } = await import('@earendil-works/pi-durable/storage/jsonl/node');
    const { BACKGROUND_CONTEXT } = await import('@earendil-works/chord/context');
    const { createPiModels } = await import('../../src/harnesses/pi/provider.js');
    const { createRegistry } = await import('@earendil-works/pi-durable');
    const models = createPiModels(server.fetch);
    models.register(specOf().access, specOf().model);
    const storage = await openNodeJsonlStorage(
      join(context.logDir!, 'r1', 'pi'),
      BACKGROUND_CONTEXT,
    );
    const harness = await Harness.open(
      storage,
      {
        models: models.models,
        registry: createRegistry(),
        settings: { extensions: [], retry: { enabled: false }, stream: { maxRetries: 0 } },
      },
      BACKGROUND_CONTEXT,
    );
    harness.resume();
    await received(server, 2);
    await harness.close(BACKGROUND_CONTEXT);
    // Each placed request went out a second time: what the adapter's pass prevents.
    expect(sent(server).sort()).toEqual([
      ['placed A', 'placed A'],
      ['placed B', 'placed B'],
    ]);
    expect(Object.keys(ids)).toHaveLength(2);
  });
});

describe('a Pi start’s abort pass (D4, D20, D29 S1)', () => {
  const started = (wrapped: Wrapped) => {
    const harness = createPiHarness(wrapped.deps)({ runId: 'r1' });
    return { harness, read: reading(harness.start(specOf(), 'hi')) };
  };

  it('attaches the conversation’s events only after its abort() resolved, and before its submit()', async () => {
    const server = serve([refusing('hi')]);
    const wrapped = wrappedPi(server.fetch);
    const { harness, read } = started(wrapped);
    await finish(read);
    await harness.end?.();
    const id = String((read.events[0] as { sessionId: string }).sessionId);
    const order = [`abort:${id}`, `aborted:${id}`, `watch:${id}`, `submit:${id}`].map((call) =>
      wrapped.calls.indexOf(call),
    );
    expect(order.every((at) => at >= 0)).toBe(true);
    expect([...order].sort((x, y) => x - y)).toEqual(order);
    expect(wrapped.aborts).toEqual([{ background: true }]);
  });

  it('an abort() that rejects fails the start before its acknowledgement, with nothing submitted', async () => {
    const unhandled: unknown[] = [];
    const note = (reason: unknown) => void unhandled.push(reason);
    process.on('unhandledRejection', note);
    try {
      const server = serve([refusing('hi')]);
      const wrapped = wrappedPi(server.fetch);
      wrapped.abortGate = gate();
      wrapped.abortGate.reject(new Error('the abort was refused'));
      const { harness, read } = started(wrapped);
      await finish(read);
      await harness.end?.();
      await flush();
      expect(read.events).toMatchObject([
        {
          type: 'error',
          error: {
            kind: 'unknown',
            message: expect.stringContaining('the abort was refused') as unknown,
          },
        },
      ]);
      expect(wrapped.calls.filter((call) => call.startsWith('submit'))).toEqual([]);
      expect(wrapped.calls.filter((call) => call.startsWith('watch'))).toEqual([]);
      expect(wrapped.calls.filter((call) => call.startsWith('stop'))).toEqual([]);
      expect(server.requests).toEqual([]);
      expect(unhandled).toEqual([]);
      expect(wrapped.open).toMatchObject({ now: 0, opened: 1, closed: 1 });
    } finally {
      process.off('unhandledRejection', note);
    }
  });

  it('an interrupt() while the abort pass is held submits nothing and ends before the acknowledgement', async () => {
    const server = serve([refusing('hi')]);
    const wrapped = wrappedPi(server.fetch);
    wrapped.abortGate = gate();
    const { harness, read } = started(wrapped);
    while (!wrapped.calls.some((call) => call.startsWith('abort:'))) await flush();
    read.session.interrupt();
    wrapped.abortGate.release();
    await flush();
    await finish(read);
    await harness.end?.();
    expect(read.events).toMatchObject([{ type: 'error', error: { kind: 'aborted' } }]);
    expect(wrapped.calls.filter((call) => call.startsWith('submit'))).toEqual([]);
    expect(server.requests).toEqual([]);
  });

  it('an interrupt() while the conversation’s creation is held submits nothing and ends before the acknowledgement', async () => {
    const server = serve([refusing('hi')]);
    const wrapped = wrappedPi(server.fetch);
    wrapped.createGate = gate();
    const { harness, read } = started(wrapped);
    while (!wrapped.calls.includes('create')) await flush();
    read.session.interrupt();
    wrapped.createGate.release();
    await flush();
    await finish(read);
    await harness.end?.();
    expect(read.events).toMatchObject([{ type: 'error', error: { kind: 'aborted' } }]);
    expect(wrapped.calls.filter((call) => call.startsWith('submit'))).toEqual([]);
    expect(server.requests).toEqual([]);
  });
});
