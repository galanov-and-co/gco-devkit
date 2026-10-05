// The abort signal of a `fetch` call, for a double that rebuilds the call as a `Request`. A `Request` made from
// `(input, init)` follows `init.signal` only while the `Request` object is alive: once it is collected, an abort of
// the caller's signal no longer reaches the `Request`'s own. A double therefore listens on, and forwards, the
// caller's signal, never the one of a `Request` it built.
export function signalOf(
  input: Parameters<typeof fetch>[0],
  init: Parameters<typeof fetch>[1],
): AbortSignal | undefined {
  return init?.signal ?? (input instanceof Request ? input.signal : undefined);
}

/** The `init` that passes `signal` on, or none when the call had no signal. */
export function withSignal(signal: AbortSignal | undefined): { signal?: AbortSignal } {
  return signal === undefined ? {} : { signal };
}
