// Close, kill and a stop during the guard on Claude's `query` (D20), on a double whose iterator ends a moment after
// `Query.close()`, as the CLI's does, and which reads the prompt as the SDK does, as soon as a message is pushed.
import type {
  AccountInfo,
  Query,
  SDKUserMessage,
  query as sdkQuery,
} from '@anthropic-ai/claude-agent-sdk';
import { describe, expect, it } from 'vitest';

import type { HarnessEvent, SessionSpec } from '../../src/contracts.js';
import { createClaudeHarness } from '../../src/harnesses/claude/adapter.js';
import { framesOf } from '../contract/replay/claude.js';

const LOGIN = (
  framesOf('guard-login').find((f) => 'accountInfo' in f) as { accountInfo: AccountInfo }
).accountInfo;

const SPEC: SessionSpec = {
  model: 'haiku',
  access: { kind: 'subscription' },
  tooling: 'none',
  builtin: null,
  tools: { specs: [], call: () => Promise.resolve({ ok: true, text: '' }) },
  workspace: false,
  mcp: {},
  keepTranscript: true,
};

const tick = () => new Promise((resolve) => setImmediate(resolve));

/** A `query` double: its iterator yields nothing and ends 50 ms after `close()`. */
function double(options: { accountInfo?: Promise<void> } = {}) {
  const state = {
    queried: false,
    closes: 0,
    interrupts: 0,
    ended: false,
    received: [] as SDKUserMessage[],
    /** The prompt's iterator, read on as the SDK reads it. */
    pending: undefined as Promise<IteratorResult<SDKUserMessage>> | undefined,
  };
  let closed = (): void => undefined;
  const whenClosed = new Promise<void>((resolve) => {
    closed = resolve;
  });
  const query = ((params: Parameters<typeof sdkQuery>[0]) => {
    state.queried = true;
    const prompt = (params.prompt as AsyncIterable<SDKUserMessage>)[Symbol.asyncIterator]();
    void (async () => {
      for (;;) {
        state.pending = prompt.next();
        const next = await state.pending;
        if (next.done) return;
        state.received.push(next.value);
      }
    })();
    const iterator = (async function* () {
      await whenClosed;
      await new Promise((resolve) => setTimeout(resolve, 50));
      state.ended = true;
    })();
    return Object.assign(iterator, {
      accountInfo: async () => {
        await options.accountInfo;
        return LOGIN;
      },
      interrupt: () => {
        state.interrupts += 1;
        return Promise.resolve(undefined);
      },
      close: () => {
        state.closes += 1;
        closed();
      },
    }) as unknown as Query;
  }) as typeof sdkQuery;
  return { query, state };
}

const start = (query: typeof sdkQuery) =>
  createClaudeHarness({ query })({ runId: 'r' }).start(SPEC, 'input');

describe('Claude close, kill and a stop during the guard (D20)', () => {
  it('close() calls Query.close() once, leaves the prompt open, and resolves after the iterator ended', async () => {
    const { query, state } = double();
    const session = start(query);
    await tick();
    expect(state.received).toHaveLength(1);
    const closing = session.close();
    expect(session.close()).toBe(closing);
    await closing;
    expect(state.ended).toBe(true);
    expect(state.closes).toBe(1);
    // The adapter did not end its prompt stream: the SDK's read of it is still waiting.
    const settled = await Promise.race([
      state.pending!.then(() => 'settled'),
      tick().then(() => 'open'),
    ]);
    expect(settled).toBe('open');
  });

  it('close() on a killed session resolves at once and calls no Query.close()', async () => {
    const { query, state } = double();
    const session = start(query);
    await tick();
    session.kill();
    const first = await Promise.race([
      session.close().then(() => 'resolved'),
      tick().then(() => 'waiting'),
    ]);
    expect(first).toBe('resolved');
    expect(state.closes).toBe(0);
    expect(state.ended).toBe(false);
  });

  it('query() runs inside start(); an interrupt() during the guard pushes no prompt and ends before output', async () => {
    let release = (): void => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { query, state } = double({ accountInfo: held });
    const session = start(query);
    expect(state.queried).toBe(true);
    session.interrupt();
    release();
    await new Promise((resolve) => setImmediate(resolve));
    const events: HarnessEvent[] = [];
    for await (const event of session.events) events.push(event);
    expect(state.received).toEqual([]);
    expect(state.interrupts).toBe(0);
    expect(events).toEqual([
      { type: 'error', error: expect.objectContaining({ kind: 'aborted' }) as unknown },
    ]);
    await session.close();
    expect(state.closes).toBe(1);
  });
});
