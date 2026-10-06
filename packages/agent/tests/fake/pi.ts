// A scripted stand-in for `pi-durable`'s `Harness` and `watchEvents` (test-only): it records the adapter's calls in
// order, hands out conversations whose `submit()` and `abort()` a test can hold or fail, and delivers the event
// batches a test stages, as one commit each.
import type { Context } from '@earendil-works/chord';
import type {
  AgentEvent,
  AgentEventStream,
  Conversation,
  Harness,
  SnapshotEvent,
  UsageState,
} from '@earendil-works/pi-durable';

import type { PiDeps } from '../../src/harnesses/pi/adapter.js';

export const EMPTY_USAGE: UsageState = { models: {}, tools: {} };

export const snapshotOf = (over: Partial<SnapshotEvent> = {}): SnapshotEvent => ({
  type: 'snapshot',
  entries: [],
  tools: [],
  compactions: [],
  inbox: [],
  agent: {},
  usage: EMPTY_USAGE,
  ...over,
});

/** A promise a test settles. */
export interface Gate {
  readonly held: Promise<void>;
  release(): void;
  reject(error: Error): void;
}

export function gate(): Gate {
  let release!: () => void;
  let reject!: (error: Error) => void;
  const held = new Promise<void>((resolve, _reject) => {
    release = resolve;
    reject = _reject;
  });
  // A gate nobody awaits yet must not be an unhandled rejection.
  held.catch(() => undefined);
  return { held, release, reject };
}

export interface FakeConversation {
  readonly id: number;
  /** What each `submit()` was given, in order. */
  readonly submitted: { content: unknown; whenBusy?: string; id: number }[];
  /** The options of each `abort()`. */
  readonly aborts: unknown[];
  /** What each `configure()` was given. */
  readonly configured: unknown[];
  /** Set to make `abort()` wait, or reject. */
  abortGate: Gate | undefined;
  /** Set to make `submit()` wait before it answers: Pi has the submission, the caller not yet its id. */
  submitGate: Gate | undefined;
  /** Set to make `submit()` reject. */
  submitError: Error | undefined;
  /** The attach snapshot the next `watch` gives. */
  snapshot: SnapshotEvent;
  /** How many times the attached stream was stopped. */
  stops: number;
  /** Set to make the attached stream's `stop()` wait, or reject. */
  stopGate: Gate | undefined;
  /** Delivers one commit's events to the attached listener, and waits for it. */
  batch(events: readonly AgentEvent[]): Promise<void>;
}

export interface FakePi {
  readonly deps: PiDeps;
  /** Every call the adapter made, in order: `open`, `create`, `conversation:1`, `inspect`, `abort:1`, … */
  readonly calls: string[];
  readonly conversations: Map<number, FakeConversation>;
  /** The conversation ids `inspect()` names: the stored ones holding a task or a submission. */
  inspected: number[];
  /** The id the next `submit()` returns; each one after it is one more. */
  nextSubmission: number;
  /** Set to hold or fail the next `createConversation()`. */
  createGate: Gate | undefined;
  /** Set to make the next `Harness.close()` reject, once. */
  closeError: Error | undefined;
  /** Set to hold every `Harness.close()` until it is released. */
  closeGate: Gate | undefined;
  /** How many `Harness` objects are open now, and how many were ever opened and closed. */
  readonly open: { now: number; opened: number; closed: number };
  /** The conversation with `id`, made on demand: a stored one a test stages before a resume. */
  conversation(id: number): FakeConversation;
}

export function fakePi(): FakePi {
  const calls: string[] = [];
  const conversations = new Map<number, FakeConversation>();
  const listeners = new Map<
    number,
    (events: readonly AgentEvent[], context: Context) => Promise<void>
  >();
  const counts = { now: 0, opened: 0, closed: 0 };
  let nextId = 1;
  let nextSubmission = 100;
  let context!: Context;

  const make = (id: number): FakeConversation => {
    const made: FakeConversation = {
      id,
      submitted: [],
      aborts: [],
      configured: [],
      abortGate: undefined,
      submitGate: undefined,
      submitError: undefined,
      snapshot: snapshotOf(),
      stops: 0,
      stopGate: undefined,
      batch: async (events) => {
        await listeners.get(id)?.(events, context);
        // The session's events reach their reader a turn of the loop later.
        await new Promise((resolve) => setImmediate(resolve));
      },
    };
    conversations.set(id, made);
    return made;
  };
  const conversation = (id: number): FakeConversation => conversations.get(id) ?? make(id);

  const handle = (fake: FakeConversation): Conversation =>
    ({
      id: fake.id,
      configure: (change: unknown) => {
        calls.push(`configure:${String(fake.id)}`);
        fake.configured.push(change);
        return Promise.resolve();
      },
      submit: async (draft: { content: unknown; whenBusy?: string }) => {
        calls.push(`submit:${String(fake.id)}`);
        if (fake.submitError !== undefined) return Promise.reject(fake.submitError);
        const id = nextSubmission++;
        fake.submitted.push({
          content: draft.content,
          ...(draft.whenBusy === undefined ? {} : { whenBusy: draft.whenBusy }),
          id,
        });
        await fake.submitGate?.held;
        return { id };
      },
      abort: async (_context: Context, options: unknown) => {
        calls.push(`abort:${String(fake.id)}`);
        fake.aborts.push(options);
        await fake.abortGate?.held;
        calls.push(`aborted:${String(fake.id)}`);
      },
    }) as unknown as Conversation;

  const fake: FakePi = {
    calls,
    conversations,
    inspected: [],
    get nextSubmission() {
      return nextSubmission;
    },
    set nextSubmission(id: number) {
      nextSubmission = id;
    },
    createGate: undefined,
    closeError: undefined,
    closeGate: undefined,
    open: counts,
    conversation,
    deps: {
      open: (_storage, _options, opening) => {
        context = opening;
        calls.push('open');
        counts.now += 1;
        counts.opened += 1;
        const harness = {
          createConversation: async () => {
            calls.push('create');
            await fake.createGate?.held;
            return handle(make(nextId++));
          },
          conversation: (id: number) => {
            calls.push(`conversation:${String(id)}`);
            const stored = conversations.get(Number(id));
            return Promise.resolve(stored === undefined ? undefined : handle(stored));
          },
          inspect: () => {
            calls.push('inspect');
            return Promise.resolve({
              scheduling: 'enabled',
              tasks: [],
              submissions: fake.inspected.map((conversationId) => ({ conversationId })),
            });
          },
          close: async () => {
            calls.push('close');
            const failure = fake.closeError;
            fake.closeError = undefined;
            await fake.closeGate?.held;
            counts.now -= 1;
            counts.closed += 1;
            if (failure !== undefined) throw failure;
          },
        };
        return Promise.resolve(harness as unknown as Harness);
      },
      watch: (_harness, id) => {
        const key = Number(id);
        calls.push(`watch:${String(key)}`);
        const watched = conversation(key);
        const stream: AgentEventStream = {
          snapshot: watched.snapshot,
          start: (listener) => {
            calls.push(`start:${String(key)}`);
            listeners.set(key, listener);
          },
          stop: async () => {
            calls.push(`stop:${String(key)}`);
            watched.stops += 1;
            listeners.delete(key);
            await watched.stopGate?.held;
            return { reason: 'stopped' } as never;
          },
          closed: new Promise(() => undefined),
        };
        return Promise.resolve(stream);
      },
    },
  };
  return fake;
}
