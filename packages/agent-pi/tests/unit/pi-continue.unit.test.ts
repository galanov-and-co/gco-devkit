// Continue, and a stop before the first turn, on the real `pi-durable` `Harness` against the mock server (W9, D4,
// D20): a run storage copied while its requests were in flight is what a killed process leaves; a start on it aborts
// every stored conversation before anything is submitted, so no placed request is sent a second time.
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import { createRegistry, Harness } from '@earendil-works/pi-durable';
import { openNodeJsonlStorage } from '@earendil-works/pi-durable/storage/jsonl/node';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import type { HarnessContext } from '../../../agent/src/contracts.js';
import {
  piServer,
  type PiFrame,
  type PiReplay,
} from '../../../agent/tests/contract/replay/pi-server.js';
import { signalOf } from '../../../agent/tests/fake/request-signal.js';
import { createPiHarness, type OpenHarness } from '../../src/adapter.server.js';
import { createPiModels } from '../../src/provider.js';
import {
  answering,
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
});

/** A model the catalog lacks: registered with a 128,000-token window, which places the staging below. */
const UNLISTED = 'mock/unlisted-model';
/** About 90,000 estimated tokens: inside the background band of that window (78,848 to 111,616), above the 20,000 kept. */
const LONG = 'word '.repeat(72_000);

interface Compactions {
  readonly fetch: typeof fetch;
  /** The summarization requests received; each is held until its signal aborts. */
  count: number;
  /** Resolves at the first one. */
  readonly first: Promise<void>;
}

/** `inner`, with every summarization request counted and held: a compaction in flight. */
function compactionsOver(inner: typeof fetch): Compactions {
  let seen: () => void = () => undefined;
  const state: Compactions = {
    count: 0,
    first: new Promise<void>((resolve) => (seen = resolve)),
    fetch: async (input, init) => {
      const request = new Request(input, init);
      const users = usersOf(await request.clone().json());
      if (users[0]?.includes('<conversation>') !== true) return inner(input, init);
      state.count += 1;
      seen();
      // Held until the caller's own signal aborts (`signalOf`): the `Request` above may be collected first.
      const signal = signalOf(input, init);
      return new Promise<Response>((_resolve, reject) => {
        if (signal?.aborted === true) reject(signal.reason as Error);
        signal?.addEventListener('abort', () => reject(signal.reason as Error));
      });
    },
  };
  return state;
}

/** Pi opened with its own background band, which the adapter turns off: what another host of Pi's storage ran. */
const openBackgrounding: OpenHarness = (storage, options, context) =>
  openPi(
    storage,
    { ...options, settings: { ...options.settings, compaction: { backgroundTokens: 32_768 } } },
    context,
  );

/**
 * A run storage copied while a threshold compaction ran in the background (a background task, not a blocking one):
 * a second turn whose input puts the transcript in the background band, its request and the compaction's in flight.
 * The adapter's own Pi starts none, so the storage is written by a Pi with the band on.
 */
async function crashedCompacting(): Promise<HarnessContext> {
  const logDir = tempDir();
  const server = serve([answering('first', 'one'), hanging('first')]);
  const compactions = compactionsOver(server.fetch);
  const harness = createPiHarness({ open: openBackgrounding, fetch: compactions.fetch })({
    runId: 'r1',
    logDir,
  });
  const read = reading(harness.start(specOf({ model: UNLISTED }), 'first'));
  await read.next('turnEnd');
  read.session.turn(LONG);
  await compactions.first;
  await received(server, 2);
  const copy = tempDir();
  cpSync(logDir, copy, { recursive: true });
  read.session.kill();
  await read.ended;
  await read.session.close();
  await harness.end?.();
  expect(compactions.count).toBe(1);
  return { runId: 'r1', logDir: copy };
}

// Under the adapter's settings, with Pi's retries off, a placed request is never sent again whether or not the pass
// ran: the stored compaction below is what the pass guards, and its control is the one that fails without it.
describe('a kill during a background compaction (D4)', () => {
  it('a continued run sends no second compaction request: every abort() passed background: true', async () => {
    const context = await crashedCompacting();
    const server = serve([refusing('another')]);
    const compactions = compactionsOver(server.fetch);
    const wrapped = wrappedPi(compactions.fetch);
    const harness = createPiHarness(wrapped.deps)(context);
    const another = reading(harness.start(specOf({ model: UNLISTED }), 'another'));
    await finish(another);
    await harness.end?.();
    expect(wrapped.aborts.length).toBeGreaterThanOrEqual(1);
    expect(
      wrapped.aborts.every((options) => (options as { background?: boolean }).background),
    ).toBe(true);
    expect(compactions.count).toBe(0);
    expect(sent(server)).toEqual([['another', 'another']]);
  });

  it('control: an abort() without background leaves the stored compaction, which sends its request again', async () => {
    const context = await crashedCompacting();
    const server = serve([refusing('another')]);
    const compactions = compactionsOver(server.fetch);
    const models = createPiModels(compactions.fetch);
    models.register(specOf().access, UNLISTED);
    const storage = await openNodeJsonlStorage(
      join(context.logDir!, 'r1', 'pi'),
      BACKGROUND_CONTEXT,
    );
    // The adapter's own settings, and every stored conversation aborted as the pass does, but for `background`.
    const harness = await Harness.open(
      storage,
      {
        models: models.models,
        registry: createRegistry(),
        settings: {
          extensions: [],
          retry: { enabled: false },
          stream: { maxRetries: 0 },
          compaction: { backgroundTokens: 0 },
        },
      },
      BACKGROUND_CONTEXT,
    );
    const inspection = await harness.inspect(BACKGROUND_CONTEXT);
    const ids = new Set(inspection.tasks.map((task) => task.record.conversationId));
    for (const id of ids)
      await (await harness.conversation(id, BACKGROUND_CONTEXT))!.abort(BACKGROUND_CONTEXT);
    harness.resume();
    await compactions.first;
    await harness.close(BACKGROUND_CONTEXT);
    expect(compactions.count).toBe(1);
  });
});

describe('a transcript the released package wrote on pi-durable 1.0.3 (gco-devkit#1884)', () => {
  /** A run's log directory holding `tests/fixtures/pi-1.0.3/<name>`, the run's `pi/` folder as that release left it. */
  const stored = (name: string): HarnessContext => {
    const logDir = tempDir();
    cpSync(join(import.meta.dirname, '../fixtures/pi-1.0.3', name), join(logDir, 'r1'), {
      recursive: true,
    });
    return { runId: 'r1', logDir };
  };

  it('a finished conversation resumes: its history and the wake go out, and the turn counts only its own call', async () => {
    const server = serve([answering('the input', 'two')]);
    const harness = createPiHarness({ open: openPi, fetch: server.fetch })(stored('finished'));
    const read = reading(harness.start(specOf({ resumeId: '2' }), 'the wake'));
    await read.turns(1);
    expect(read.events[0]).toEqual({ type: 'acknowledged', sessionId: '2' });
    expect(server.requests.map((request) => usersOf(request.body))).toEqual([
      ['the input', 'the wake'],
    ]);
    expect(read.events.at(-1)).toMatchObject({
      type: 'turnEnd',
      text: 'two',
      usage: { input: 10, cached: 0, output: 5 },
    });
    await read.session.close();
    await harness.end?.();
  });

  it('a conversation whose request was in flight when the process died resumes without sending that request again', async () => {
    const server = serve([answering('the input', 'two')]);
    const harness = createPiHarness({ open: openPi, fetch: server.fetch })(stored('in-flight'));
    const read = reading(harness.start(specOf({ resumeId: '2' }), 'the wake'));
    await read.turns(1);
    expect(server.requests.map((request) => usersOf(request.body))).toEqual([
      ['the input', 'the wake'],
    ]);
    expect(read.events.at(-1)).toMatchObject({ type: 'turnEnd', text: 'two', continues: false });
    await read.session.close();
    await harness.end?.();
  });
});

describe('a Pi start’s abort pass (D4, D20, D29 S1)', () => {
  const started = (wrapped: Wrapped) => {
    const harness = createPiHarness(wrapped.deps)({ runId: 'r1' });
    return { harness, read: reading(harness.start(specOf(), 'hi')) };
  };

  it('a pass that failed is made again by the next start, which then succeeds', async () => {
    const server = serve([answering('hi', 'answered')]);
    const wrapped = wrappedPi(server.fetch);
    wrapped.abortGate = gate();
    wrapped.abortGate.reject(new Error('the abort was refused'));
    const { harness, read } = started(wrapped);
    await finish(read);
    expect(read.events).toMatchObject([{ type: 'error', error: { kind: 'unknown' } }]);
    wrapped.abortGate = undefined;
    const again = reading(harness.start(specOf(), 'hi'));
    await again.turns(1);
    await again.session.close();
    await harness.end?.();
    expect(again.events.at(-1)).toMatchObject({
      type: 'turnEnd',
      text: 'answered',
      continues: false,
    });
    expect(wrapped.calls.filter((call) => call === 'inspect')).toHaveLength(2);
  });

  it('observes the conversation only after its abort() resolved, and before its submit()', async () => {
    const server = serve([refusing('hi')]);
    const wrapped = wrappedPi(server.fetch);
    const { harness, read } = started(wrapped);
    await finish(read);
    await harness.end?.();
    const id = String((read.events[0] as { sessionId: string }).sessionId);
    const order = [`abort:${id}`, `aborted:${id}`, `observe:${id}`, `submit:${id}`].map((call) =>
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
      expect(wrapped.calls.filter((call) => call.startsWith('observe'))).toEqual([]);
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
