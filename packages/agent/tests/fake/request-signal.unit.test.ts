// The signal a fetch double forwards (tests/fake/request-signal.ts): the caller's own object, never a copy.
import { describe, expect, it } from 'vitest';

import { signalOf, withSignal } from './request-signal.js';

describe('signalOf', () => {
  const URL_ = 'https://example.com/';

  it('is the init’s signal, the same object', () => {
    const { signal } = new AbortController();
    expect(signalOf(URL_, { signal })).toBe(signal);
  });

  it('prefers the init’s signal to the Request’s, as fetch does', () => {
    const { signal } = new AbortController();
    const request = new Request(URL_, { signal: new AbortController().signal });
    expect(signalOf(request, { signal })).toBe(signal);
  });

  it('is the Request’s own signal when the init has none', () => {
    const request = new Request(URL_, { signal: new AbortController().signal });
    expect(signalOf(request, undefined)).toBe(request.signal);
    expect(signalOf(request, {})).toBe(request.signal);
  });

  it('is undefined for a URL or a string with no init signal', () => {
    expect(signalOf(URL_, undefined)).toBeUndefined();
    expect(signalOf(new URL(URL_), { method: 'POST' })).toBeUndefined();
  });
});

describe('withSignal', () => {
  it('passes the signal on as an init, the same object', () => {
    const { signal } = new AbortController();
    const init = withSignal(signal);
    expect(Object.keys(init)).toEqual(['signal']);
    expect(init.signal).toBe(signal);
  });

  it('is an init with no signal key when there was none', () => {
    expect(withSignal(undefined)).toEqual({});
    expect(withSignal(undefined)).not.toHaveProperty('signal');
  });
});
