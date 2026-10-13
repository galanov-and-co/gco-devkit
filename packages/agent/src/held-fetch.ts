// A `fetch` that never resets a request before its reply because its caller ended it.
//
// Undici 8.10.2, the `fetch` of Node 26.9.0, ends an HTTP/2 request by closing its stream and destroying it in the
// same tick. The close's reset waits for the stream's `finish`, which a destroyed stream never emits, so a request
// ended while it is still being sent is never reset. The server answers it, Node takes the answer for a new stream
// that nobody listens to, and the error that later closes the connection (an idle timeout) is thrown on that stream
// and ends the host process. So a request whose caller ends it before its reply is held: the caller's promise
// rejects at once, and the request runs to its reply, whose body is then cancelled, or is reset at `holdMs`.
// A request ended after its reply came is reset at once: its stream has been sent.

/**
 * `inner`, with each request's signal held off until the reply: an abort before the reply rejects the caller with
 * the signal's reason at once and ends the request at its reply (the body cancelled) or `holdMs` after the abort,
 * whichever comes first; an abort after the reply ends it at once. A request with no signal goes through as it is.
 */
export function heldFetch(inner: typeof fetch, holdMs: number): typeof fetch {
  return (input, init) => {
    const signal = init?.signal ?? (input instanceof Request ? input.signal : undefined);
    if (signal === undefined || signal === null) return inner(input, init);
    if (signal.aborted) return Promise.reject(signal.reason as Error);
    const ender = new AbortController();
    const end = (): void => ender.abort(signal.reason);
    let hold: ReturnType<typeof setTimeout> | undefined;
    let abortedBeforeReply = (): void => undefined;
    const leftBeforeReply = new Promise<never>((_resolve, reject) => {
      abortedBeforeReply = () => {
        reject(signal.reason as Error);
        hold = setTimeout(end, holdMs);
        // The timer adds nothing to the process's life; the held request's socket keeps it up until `holdMs`.
        (hold as { unref?: () => void }).unref?.();
      };
    });
    leftBeforeReply.catch(() => undefined);
    signal.addEventListener('abort', abortedBeforeReply, { once: true });
    // A `fetch` that throws rejects, as the platform's does.
    const fetched = new Promise<Response>((resolve) => {
      resolve(inner(input, { ...init, signal: ender.signal }));
    });
    const replied = async (): Promise<void> => {
      let response: Response;
      try {
        response = await fetched;
      } catch {
        return;
      } finally {
        signal.removeEventListener('abort', abortedBeforeReply);
        clearTimeout(hold);
      }
      if (signal.aborted) {
        // The caller has gone: nobody reads the body.
        response.body?.cancel(signal.reason).catch(() => undefined);
        end();
        return;
      }
      signal.addEventListener('abort', end, { once: true });
    };
    void replied();
    return Promise.race([fetched, leftBeforeReply]);
  };
}
