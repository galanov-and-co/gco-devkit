// The real `pi-durable` `Harness` behind a wrapper (test-only): it records the adapter's calls in order, and lets a
// test hold or fail an `abort()`, a conversation's creation, its observation or a `submit()`, end the observation,
// replace a submission's `wait()`, step into its `status()`, or fail the `Harness`'s close.
import {
  Harness,
  type Conversation,
  type Observer,
  type SettledSubmissionRecord,
  type Submission,
  type SubmissionRecord,
  type WatchEnd,
} from '@earendil-works/pi-durable';

import type { OpenHarness, PiDeps } from '../../src/adapter.js';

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

export interface Wrapped {
  readonly deps: PiDeps;
  /**
   * Every call the adapter made, in order: `open`, `create`, `conversation:1`, `inspect`, `abort:1`, `aborted:1`,
   * `observe:1`, `detach:1`, `submit:1`, `close`, …
   */
  readonly calls: string[];
  /** The options of each `abort()`. */
  readonly aborts: unknown[];
  /** Set to make every `abort()` wait, then reject when the gate rejects. */
  abortGate: Gate | undefined;
  /** Set to make every `createConversation()` wait. */
  createGate: Gate | undefined;
  /** Set to make every `observeConversation()` wait. */
  observeGate: Gate | undefined;
  /** Set to end every observation with this, once attached: the view failing as Pi reports it. */
  viewEnd: WatchEnd | undefined;
  /** Each `submit()` takes the next gate queued here: it waits on it before Pi sees it, and rejects when it rejects. */
  readonly submitGates: Gate[];
  /** The submissions Pi accepted, in order, unwrapped. */
  readonly submissions: Submission[];
  /** Set to read every submission's `status()` through this: `read` is Pi's own. */
  status: ((read: () => Promise<SubmissionRecord>) => Promise<SubmissionRecord>) | undefined;
  /** Set to answer every submission's `wait()` with this instead of Pi's verdict. */
  wait: (() => Promise<SettledSubmissionRecord>) | undefined;
  /** Set to make the next `Harness.close()` reject with this error, after closing. */
  closeError: Error | undefined;
  readonly open: { now: number; opened: number; closed: number };
}

/** A property of `target`, a method bound to it. */
function bound(target: object, property: string | symbol): unknown {
  const value: unknown = Reflect.get(target, property, target);
  return typeof value === 'function' ? (value.bind(target) as unknown) : value;
}

export function wrappedPi(fetchImpl?: typeof fetch): Wrapped {
  const calls: string[] = [];
  const aborts: unknown[] = [];
  const counts = { now: 0, opened: 0, closed: 0 };

  const conversationOf = (inner: Conversation): Conversation =>
    new Proxy(inner, {
      get(target, property) {
        if (property === 'abort')
          return async (context: never, options?: { background?: boolean }) => {
            calls.push(`abort:${String(target.id)}`);
            aborts.push(options);
            await wrapped.abortGate?.held;
            const result = await target.abort(context, options);
            calls.push(`aborted:${String(target.id)}`);
            return result;
          };
        if (property === 'submit')
          return async (draft: never, context: never) => {
            calls.push(`submit:${String(target.id)}`);
            await wrapped.submitGates.shift()?.held;
            const submission = await target.submit(draft, context);
            wrapped.submissions.push(submission);
            const wait = wrapped.wait;
            return new Proxy(submission, {
              get: (inner, key) => {
                if (key === 'wait' && wait !== undefined) return wait;
                const status = wrapped.status;
                if (key === 'status' && status !== undefined)
                  return (ctx: never) => status(() => inner.status(ctx));
                return bound(inner, key);
              },
            });
          };
        return bound(target, property);
      },
    });

  const open: OpenHarness = async (storage, options, context) => {
    calls.push('open');
    const inner = await Harness.open(storage, options, context);
    counts.now += 1;
    counts.opened += 1;
    const proxy = new Proxy(inner, {
      get(target, property) {
        if (property === 'createConversation')
          return async (init: never, ctx: never) => {
            calls.push('create');
            await wrapped.createGate?.held;
            return conversationOf(await target.createConversation(init, ctx));
          };
        if (property === 'conversation')
          return async (id: never, ctx: never) => {
            calls.push(`conversation:${String(id)}`);
            const found = await target.conversation(id, ctx);
            return found === undefined ? undefined : conversationOf(found);
          };
        if (property === 'inspect')
          return (ctx: never) => {
            calls.push('inspect');
            return target.inspect(ctx);
          };
        if (property === 'observeConversation')
          return async (id: never, observer: never, ctx: never) => {
            calls.push(`observe:${String(id)}`);
            await wrapped.observeGate?.held;
            const observation = await target.observeConversation(id, observer, ctx);
            const end = wrapped.viewEnd;
            if (end !== undefined) (observer as Observer<unknown>).end(end);
            return {
              value: observation.value,
              detach: () => {
                calls.push(`detach:${String(id)}`);
                observation.detach();
              },
            };
          };
        if (property === 'close')
          return async (ctx: never) => {
            calls.push('close');
            await target.close(ctx);
            counts.now -= 1;
            counts.closed += 1;
            const error = wrapped.closeError;
            wrapped.closeError = undefined;
            if (error !== undefined) throw error;
          };
        return bound(target, property);
      },
    });
    return proxy;
  };

  const wrapped: Wrapped = {
    calls,
    aborts,
    abortGate: undefined,
    createGate: undefined,
    observeGate: undefined,
    viewEnd: undefined,
    submitGates: [],
    submissions: [],
    status: undefined,
    wait: undefined,
    closeError: undefined,
    open: counts,
    deps: { open, ...(fetchImpl === undefined ? {} : { fetch: fetchImpl }) },
  };
  return wrapped;
}
