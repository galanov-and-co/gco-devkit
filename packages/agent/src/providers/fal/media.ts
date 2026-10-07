// fal's media jobs on its queue, over the package's own `fetch` (D23): no client library, so nothing retries a
// submit behind the package and nothing reads the host's environment. Every request the provider can send:
//
//   submit    POST  https://queue.fal.run/<endpoint>           Authorization, Accept, Content-Type   never retried
//   status    GET   the submit reply's `status_url`            Authorization, Accept                 the caller repeats
//   result    GET   the submit reply's `response_url`          Authorization, Accept                 the caller repeats
//   cancel    PUT   the submit reply's `cancel_url`            Authorization, Accept                 once
//   pricing   GET   https://api.fal.ai/v1/models/pricing?…     Authorization, Accept                 until one is read
//   download  GET   each `images[].url` of the result          none                                  with its result
//
// The key is the caller's `access.apiKey` and nothing else; it goes only to the two origins above, on requests that
// follow no redirect. The URLs of a job come from the submit's reply (the owner/alias form, which cannot be rebuilt
// from the endpoint: probes/fal-live-report.md A1), or from a log that kept them, and each is checked to be on the
// queue's origin before the key is sent to it. There is no upload: a reference image goes as a data URI (input.ts).
//
// Every request has an end (`bounded`): one whose reply, body included, has not been read after `mediaFailMs` is
// given up, and is then a request without a reply, as one that failed at the connection is. Every request but the
// submit also ends with its caller's signal. The submit takes none: once sent, fal may have taken the job, so it is
// waited for, and its end is the bound.
import { falError, falStatusError } from './errors.js';
import { falInput } from './input.js';
import { createPricing } from './pricing.js';
import type { Cost, MediaAccess, MediaFile, MediaProvider, MediaRead } from '../../contracts.js';
import { defaults } from '../../declarations/defaults.js';
import { AgentError, MediaJobError, SubmitUnanswered } from '../../errors.js';

const QUEUE_ORIGIN = 'https://queue.fal.run';

/** An endpoint id: path segments of letters, digits, dots, dashes and underscores, none of them `.` or `..`. */
const ENDPOINT = /^[A-Za-z0-9_-][A-Za-z0-9._-]*(\/[A-Za-z0-9_-][A-Za-z0-9._-]*)*$/;

export interface FalMediaOptions {
  /** The `fetch` every request goes through; the runtime's own by default. */
  readonly fetch?: typeof fetch;
}

interface Reply {
  readonly status: number;
  readonly ok: boolean;
  readonly headers: Headers;
  /** The parsed JSON body, or `undefined` for a body that is not JSON. */
  readonly body: unknown;
}

/** A job's ending reply, with what reading its cost takes. */
interface Ended {
  readonly key: string;
  readonly endpoint: string;
  readonly reply: Reply;
  readonly signal: AbortSignal | undefined;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function keyOf(access: MediaAccess | undefined): string {
  const key: unknown = access?.apiKey;
  if (typeof key !== 'string' || key === '')
    throw new AgentError('auth', 'a fal call needs the key passed in code as access.apiKey');
  return key;
}

/** A job's URL, refused unless it is exactly on the queue's origin: the key is sent nowhere else. */
function queueUrl(url: string, name: string, kind: 'invalid' | 'unknown'): string {
  let parsed: URL | undefined;
  try {
    parsed = new URL(url);
  } catch {
    parsed = undefined;
  }
  if (parsed?.origin !== QUEUE_ORIGIN || parsed.username !== '' || parsed.password !== '')
    throw new AgentError(kind, `the job's ${name} is not on ${QUEUE_ORIGIN}`);
  return url;
}

/** Why `bounded` gave a request up: no reply was read in the time a request is given. */
class NoReply extends Error {}

/**
 * Runs one request to its end: its reply read, `signal` aborted, or `mediaFailMs` gone by, whichever comes first.
 * The request gets a signal that aborts in the last two cases, and the wait ends then whether or not the request
 * heeds it, so a `fetch` or a body read that ignores its signal holds nothing. Rejects with the signal's reason on
 * an abort and with `NoReply` on the bound; leaves no timer and no listener.
 */
async function bounded<T>(
  signal: AbortSignal | undefined,
  request: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  signal?.throwIfAborted();
  const ender = new AbortController();
  let giveUp: (reason: Error) => void = () => undefined;
  const givenUp = new Promise<never>((_resolve, reject) => {
    giveUp = (reason) => {
      ender.abort(reason);
      reject(reason);
    };
  });
  const aborted = (): void => giveUp(signal?.reason as Error);
  const timer = setTimeout(() => giveUp(new NoReply()), defaults.mediaFailMs);
  signal?.addEventListener('abort', aborted, { once: true });
  try {
    const work = request(ender.signal);
    // A request given up may still reject later: that rejection is nobody's.
    work.catch(() => undefined);
    return await Promise.race([work, givenUp]);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', aborted);
  }
}

const text = (value: unknown): string | undefined =>
  typeof value === 'string' && value !== '' ? value : undefined;

/** An output's name in the run folder: fal's `file_name`, or the URL's last segment, kept to plain characters. */
function nameOf(image: Record<string, unknown>, url: URL, at: number): string {
  const given = text(image['file_name']) ?? url.pathname.split('/').pop() ?? '';
  const plain = given.replace(/[^A-Za-z0-9._-]/g, '_').replace(/^\.+/, '');
  return plain === '' ? `output-${String(at)}` : plain;
}

export function createFalMedia(options: FalMediaOptions = {}): MediaProvider {
  // The runtime's `fetch` is looked up at each call, so nothing is bound at load.
  const send: typeof fetch = options.fetch ?? ((input, init) => fetch(input, init));
  const pricing = createPricing();

  /**
   * One keyed request, bounded. Rejects as `fetch` does, and likewise when the reply's body cannot be read to its
   * end: a reply cut off is no reply. A body that is read and is not JSON reads as `undefined`.
   */
  function keyed(
    key: string,
    request: { method: string; url: string; body?: unknown; signal?: AbortSignal | undefined },
  ): Promise<Reply> {
    return bounded(request.signal, async (signal) => {
      const response = await send(request.url, {
        method: request.method,
        headers: {
          Authorization: `Key ${key}`,
          Accept: 'application/json',
          ...(request.body === undefined ? {} : { 'Content-Type': 'application/json' }),
        },
        // A redirect is never followed with the key: a 3xx is a reply fal's queue did not write.
        redirect: 'manual',
        ...(request.body === undefined ? {} : { body: JSON.stringify(request.body) }),
        signal,
      });
      const raw = await response.text();
      let body: unknown;
      try {
        body = JSON.parse(raw);
      } catch {
        body = undefined;
      }
      return { status: response.status, ok: response.ok, headers: response.headers, body };
    });
  }

  /** A read: the reply, or `undefined` for a request without a reply. An abort rejects. */
  async function read(
    key: string,
    url: string,
    signal: AbortSignal | undefined,
  ): Promise<Reply | undefined> {
    signal?.throwIfAborted();
    try {
      return await keyed(key, { method: 'GET', url, signal });
    } catch {
      signal?.throwIfAborted();
      return undefined;
    }
  }

  /** An output's bytes, or `undefined` when the download failed. The URL is public: no header of ours goes. */
  async function download(
    url: URL,
    signal: AbortSignal | undefined,
  ): Promise<Uint8Array | undefined> {
    try {
      return await bounded(signal, async (ending) => {
        const response = await send(url.href, { signal: ending });
        if (!response.ok) return undefined;
        return new Uint8Array(await response.arrayBuffer());
      });
    } catch {
      signal?.throwIfAborted();
      return undefined;
    }
  }

  /** What a job cost, from the units the reply that ended it bills; `unknown` when no price is read. */
  function costOf({ key, endpoint, reply, signal }: Ended): Promise<Cost> {
    return pricing.cost(
      { endpoint, units: reply.headers.get('x-fal-billable-units') },
      async (url, ending) => {
        const priced = await keyed(key, { method: 'GET', url, signal: ending });
        return priced.ok ? priced.body : undefined;
      },
      signal,
    );
  }

  /** The failure fal's reply states, with the job's cost where the reply bills units: a failed job has one too. */
  async function failed(stated: AgentError, ended: Ended): Promise<AgentError> {
    if (ended.reply.headers.get('x-fal-billable-units') === null) return stated;
    return new MediaJobError(stated, await costOf(ended));
  }

  return {
    async submit(access, request) {
      const key = keyOf(access);
      if (!ENDPOINT.test(request.endpoint))
        throw new AgentError('invalid', `'${request.endpoint}' is not a fal endpoint id`);
      const body = falInput(request);
      let reply: Reply;
      try {
        reply = await keyed(key, {
          method: 'POST',
          url: `${QUEUE_ORIGIN}/${request.endpoint}`,
          body,
        });
      } catch (error) {
        // Whether fal took the job is not known, and a second submit could be a second bill: it is not retried.
        throw new SubmitUnanswered(
          error instanceof NoReply
            ? `the submit to fal had no reply for ${String(defaults.mediaFailMs / 1000)} s`
            : 'the submit to fal failed at the connection',
          error,
        );
      }
      if (!reply.ok) throw falError(reply.status, reply.body) ?? falStatusError(reply.status);
      const made = isRecord(reply.body) ? reply.body : {};
      const jobId = text(made['request_id']);
      const urls = [made['status_url'], made['response_url'], made['cancel_url']].map(text);
      const [statusUrl, responseUrl, cancelUrl] = urls;
      if (
        jobId === undefined ||
        statusUrl === undefined ||
        responseUrl === undefined ||
        cancelUrl === undefined
      )
        throw new AgentError('unknown', "fal's submit reply names no job and its URLs");
      return {
        jobId,
        endpoint: request.endpoint,
        statusUrl: queueUrl(statusUrl, 'status URL', 'unknown'),
        responseUrl: queueUrl(responseUrl, 'response URL', 'unknown'),
        cancelUrl: queueUrl(cancelUrl, 'cancel URL', 'unknown'),
      };
    },

    async status(access, job, signal) {
      const key = keyOf(access);
      const reply = await read(key, queueUrl(job.statusUrl, 'status URL', 'invalid'), signal);
      if (reply === undefined) return 'unreadable';
      if (!reply.ok) {
        const stated = falError(reply.status, reply.body);
        if (stated !== undefined)
          throw await failed(stated, { key, endpoint: job.endpoint, reply, signal });
        return 'unreadable';
      }
      // Only `status` is read: a failed job's status is a plain COMPLETED, and its outcome is its result's
      // (probes/fal-live-report.md A4), so an `error` field here decides nothing.
      const status = isRecord(reply.body) ? reply.body['status'] : undefined;
      if (status === 'COMPLETED') return 'completed';
      if (status === 'IN_QUEUE' || status === 'IN_PROGRESS') return 'pending';
      throw new AgentError('unknown', "fal's status reply names no status the queue documents");
    },

    async result(access, job, signal): Promise<MediaRead> {
      const key = keyOf(access);
      const reply = await read(key, queueUrl(job.responseUrl, 'response URL', 'invalid'), signal);
      if (reply === undefined) return { read: false };
      if (!reply.ok) {
        const stated = falError(reply.status, reply.body);
        if (stated !== undefined)
          throw await failed(stated, { key, endpoint: job.endpoint, reply, signal });
        return { read: false };
      }
      const images = isRecord(reply.body) ? reply.body['images'] : undefined;
      if (!Array.isArray(images) || images.length === 0)
        throw new AgentError('unknown', "fal's result names no images");
      const named = (images as unknown[]).map((image, at) => {
        const url = isRecord(image) ? text(image['url']) : undefined;
        const parsed = url === undefined || !URL.canParse(url) ? undefined : new URL(url);
        if (!isRecord(image) || parsed?.protocol !== 'https:')
          throw new AgentError(
            'unknown',
            `fal's result names no https URL for image ${String(at)}`,
          );
        return { name: nameOf(image, parsed, at), url: parsed };
      });
      const files: MediaFile[] = [];
      for (const { name, url } of named) {
        const data = await download(url, signal);
        // The job is done and its result stays readable: the caller reads it again.
        if (data === undefined) return { read: false };
        files.push({ name, url: url.href, data });
      }
      const cost = await costOf({ key, endpoint: job.endpoint, reply, signal });
      return { read: true, files, cost };
    },

    async cancel(access, job, signal) {
      const key = keyOf(access);
      const url = queueUrl(job.cancelUrl, 'cancel URL', 'invalid');
      // 202 CANCELLATION_REQUESTED, 400 ALREADY_COMPLETED, 404 NOT_FOUND, no reply or an abort: the caller stops
      // either way.
      await keyed(key, { method: 'PUT', url, signal }).catch(() => undefined);
    },
  };
}
