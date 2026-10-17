// `heldFetch` (src/held-fetch.ts): a request its caller ends before the reply is held to that reply or `holdMs`,
// never reset while it may still be being sent. Each state of the signal against the reply: none, ended before the
// call, ended before a reply that comes in the hold, before a reply that does not, before a failure, after the
// reply, and never.
import { afterEach, describe, expect, it, vi } from 'vitest';

import { heldFetch } from '../../src/held-fetch.js';

const HOLD = 10_000;

/** An inner `fetch` whose one request settles when the test says, keeping the signal and init it was given. */
function pending(): {
  fetch: typeof fetch;
  calls: { input: RequestInfo | URL; init: RequestInit | undefined }[];
  reply: (response: Response) => void;
  fail: (error: Error) => void;
} {
  const calls: { input: RequestInfo | URL; init: RequestInit | undefined }[] = [];
  let reply: (response: Response) => void = () => undefined;
  let fail: (error: Error) => void = () => undefined;
  return {
    calls,
    reply: (response) => reply(response),
    fail: (error) => fail(error),
    fetch: (input, init) => {
      calls.push({ input, init });
      return new Promise<Response>((resolve, reject) => {
        reply = resolve;
        fail = reject;
      });
    },
  };
}

const settled = async <T>(promise: Promise<T>): Promise<unknown> =>
  promise.then(
    (value) => ({ value }),
    (error: unknown) => ({ error }),
  );

/** A reply whose body records a cancel. */
function cancellable(): { response: Response; cancelled: unknown[] } {
  const cancelled: unknown[] = [];
  const body = new ReadableStream<Uint8Array>({
    cancel(reason) {
      cancelled.push(reason);
    },
  });
  return { response: new Response(body), cancelled };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('heldFetch', () => {
  it('a request with no signal goes through as it is', async () => {
    const inner = pending();
    const init = { method: 'GET' };
    const sent = heldFetch(inner.fetch, HOLD)('https://example.test/a', init);
    expect(inner.calls).toEqual([{ input: 'https://example.test/a', init }]);
    const response = new Response('ok');
    inner.reply(response);
    expect(await sent).toBe(response);
  });

  it('a signal ended before the call rejects with its reason and sends nothing', async () => {
    const inner = pending();
    const ender = new AbortController();
    const reason = new Error('gone');
    ender.abort(reason);
    expect(
      await settled(
        heldFetch(inner.fetch, HOLD)('https://example.test/a', { signal: ender.signal }),
      ),
    ).toEqual({
      error: reason,
    });
    expect(inner.calls).toEqual([]);
  });

  it('an end before the reply rejects at once; the request is held to its reply, whose body is cancelled', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const inner = pending();
    const ender = new AbortController();
    const reason = new Error('the run ended');
    const sent = settled(
      heldFetch(inner.fetch, HOLD)('https://example.test/a', { signal: ender.signal }),
    );
    const own = inner.calls[0]!.init!.signal!;
    expect(own).not.toBe(ender.signal);
    ender.abort(reason);
    expect(await sent).toEqual({ error: reason });
    // Held: the request's own signal has not ended, and the hold is the one timer.
    expect(own.aborted).toBe(false);
    expect(vi.getTimerCount()).toBe(1);
    const { response, cancelled } = cancellable();
    inner.reply(response);
    await vi.waitFor(() => expect(own.aborted).toBe(true));
    expect(own.reason).toBe(reason);
    expect(cancelled).toEqual([reason]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('an end before a reply with no body ends the request at the reply', async () => {
    const inner = pending();
    const ender = new AbortController();
    const sent = settled(
      heldFetch(inner.fetch, HOLD)('https://example.test/a', { signal: ender.signal }),
    );
    const own = inner.calls[0]!.init!.signal!;
    ender.abort(new Error('gone'));
    await sent;
    inner.reply(new Response(null, { status: 204 }));
    await vi.waitFor(() => expect(own.aborted).toBe(true));
  });

  it('an end before a reply that does not come resets the request at holdMs', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const inner = pending();
    const ender = new AbortController();
    const reason = new Error('the run ended');
    const sent = settled(
      heldFetch(inner.fetch, HOLD)('https://example.test/a', { signal: ender.signal }),
    );
    const own = inner.calls[0]!.init!.signal!;
    ender.abort(reason);
    expect(await sent).toEqual({ error: reason });
    await vi.advanceTimersByTimeAsync(HOLD - 1);
    expect(own.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(own.aborted).toBe(true);
    expect(own.reason).toBe(reason);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('an end before a request that then fails keeps the end’s reason and leaves no timer', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const inner = pending();
    const ender = new AbortController();
    const reason = new Error('the run ended');
    const sent = settled(
      heldFetch(inner.fetch, HOLD)('https://example.test/a', { signal: ender.signal }),
    );
    ender.abort(reason);
    inner.fail(new TypeError('fetch failed'));
    expect(await sent).toEqual({ error: reason });
    await vi.waitFor(() => expect(vi.getTimerCount()).toBe(0));
  });

  it('an end after the reply ends the request at once', async () => {
    const inner = pending();
    const ender = new AbortController();
    const sent = heldFetch(inner.fetch, HOLD)('https://example.test/a', { signal: ender.signal });
    const own = inner.calls[0]!.init!.signal!;
    const response = new Response('body');
    inner.reply(response);
    expect(await sent).toBe(response);
    const reason = new Error('enough');
    ender.abort(reason);
    expect(own.aborted).toBe(true);
    expect(own.reason).toBe(reason);
  });

  it('a request that fails with no end rejects with its own error', async () => {
    const inner = pending();
    const ender = new AbortController();
    const sent = settled(
      heldFetch(inner.fetch, HOLD)('https://example.test/a', { signal: ender.signal }),
    );
    const error = new TypeError('fetch failed');
    inner.fail(error);
    expect(await sent).toEqual({ error });
  });

  it('a fetch that throws rejects with its error and holds nothing', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const error = new TypeError('bad input');
    const ender = new AbortController();
    const throwing: typeof fetch = () => {
      throw error;
    };
    const sent = settled(
      heldFetch(throwing, HOLD)('https://example.test/a', { signal: ender.signal }),
    );
    expect(await sent).toEqual({ error });
    ender.abort(new Error('later'));
    expect(vi.getTimerCount()).toBe(0);
  });

  it('a Request carrying the signal is held the same', async () => {
    const inner = pending();
    const ender = new AbortController();
    const request = new Request('https://example.test/a', { signal: ender.signal });
    const sent = settled(heldFetch(inner.fetch, HOLD)(request));
    const own = inner.calls[0]!.init!.signal!;
    ender.abort(new Error('gone'));
    expect(await sent).toMatchObject({ error: { message: 'gone' } });
    expect(own.aborted).toBe(false);
    inner.reply(new Response('late'));
    await vi.waitFor(() => expect(own.aborted).toBe(true));
  });
});
