// The real `pi-durable` `Harness` behind a wrapper (test-only): it records the adapter's calls in order, and lets a
// test hold or fail an `abort()` or a conversation's creation, or strip `background` from every `abort()`.
import { Harness, watchEvents, type Conversation } from '@earendil-works/pi-durable';

import { gate, type Gate } from './pi.js';
import type { OpenHarness, PiDeps } from '../../src/harnesses/pi/adapter.js';

export { gate, type Gate };

export interface Wrapped {
  readonly deps: PiDeps;
  /** Every call the adapter made, in order: `open`, `create`, `conversation:1`, `inspect`, `abort:1`, `aborted:1`, … */
  readonly calls: string[];
  /** The options of each `abort()`. */
  readonly aborts: unknown[];
  /** Set to make every `abort()` wait, then reject when the gate rejects. */
  abortGate: Gate | undefined;
  /** Set to make every `createConversation()` wait. */
  createGate: Gate | undefined;
  /** Set to strip `background` from every `abort()`'s options: the control for D4's background rule. */
  stripBackground: boolean;
  readonly open: { now: number; opened: number; closed: number };
}

export function wrappedPi(fetchImpl?: typeof fetch): Wrapped {
  const calls: string[] = [];
  const aborts: unknown[] = [];
  const counts = { now: 0, opened: 0, closed: 0 };
  /** Each wrapper's own `Harness`: `watchEvents` reads the real one's private state. */
  const inners = new WeakMap<object, Harness>();

  const conversationOf = (inner: Conversation): Conversation =>
    new Proxy(inner, {
      get(target, property) {
        if (property === 'abort')
          return async (context: never, options?: { background?: boolean }) => {
            calls.push(`abort:${String(target.id)}`);
            aborts.push(options);
            await wrapped.abortGate?.held;
            const passed = wrapped.stripBackground ? undefined : options;
            const result = await target.abort(context, passed);
            calls.push(`aborted:${String(target.id)}`);
            return result;
          };
        if (property === 'submit')
          return (draft: never, context: never) => {
            calls.push(`submit:${String(target.id)}`);
            return target.submit(draft, context);
          };
        const value: unknown = Reflect.get(target, property, target);
        return typeof value === 'function' ? (value.bind(target) as unknown) : value;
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
        if (property === 'close')
          return async (ctx: never) => {
            calls.push('close');
            await target.close(ctx);
            counts.now -= 1;
            counts.closed += 1;
          };
        const value: unknown = Reflect.get(target, property, target);
        return typeof value === 'function' ? (value.bind(target) as unknown) : value;
      },
    });
    inners.set(proxy, inner);
    return proxy;
  };

  const wrapped: Wrapped = {
    calls,
    aborts,
    abortGate: undefined,
    createGate: undefined,
    stripBackground: false,
    open: counts,
    deps: {
      open,
      ...(fetchImpl === undefined ? {} : { fetch: fetchImpl }),
      watch: async (harness, id, context) => {
        calls.push(`watch:${String(id)}`);
        const stream = await watchEvents(inners.get(harness) ?? harness, id, context);
        return {
          snapshot: stream.snapshot,
          start: (listener) => stream.start(listener),
          stop: () => {
            calls.push(`stop:${String(id)}`);
            return stream.stop();
          },
          closed: stream.closed,
        };
      },
    },
  };
  return wrapped;
}
