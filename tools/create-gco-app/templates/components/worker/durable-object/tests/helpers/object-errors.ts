/**
 * The vitest pool reports each error a Durable Object throws to its caller as an unhandled error too, beside the
 * rejection the caller awaits: `remote: true`, or `durableObjectReset: true` from a failed start. A host's test
 * config drops those, so an awaited rejection does not fail the run. The blind spot: a test that leaves a rejecting
 * RPC call un-awaited carries the same flags, so it passes too. Only a host takes this filter; other Workers' runs
 * still fail on it.
 */
export function isRemoteError(error: unknown): boolean | void {
  if (typeof error !== 'object' || error === null) return;
  const flags = error as { remote?: unknown; durableObjectReset?: unknown };
  if (flags.remote === true || flags.durableObjectReset === true) return false;
}

/** A Vite plugin that sets the test config's unhandled-error filter. */
interface ObjectErrorsPlugin {
  readonly name: string;
  config(): { test: { onUnhandledError: typeof isRemoteError } };
}

/** The plugin that gives a host's test config the filter. */
export function objectErrorsPlugin(): ObjectErrorsPlugin {
  return {
    name: 'gco-object-errors',
    config: () => ({ test: { onUnhandledError: isRemoteError } }),
  };
}
