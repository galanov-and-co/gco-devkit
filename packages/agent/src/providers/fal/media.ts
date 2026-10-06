// fal's media jobs on its queue, over the package's own `fetch` (D23): no client library, so nothing retries a
// submit behind the package and nothing reads the host's environment. Every request the provider can send:
//
//   submit    POST  https://queue.fal.run/<endpoint>           Authorization, Accept, Content-Type   never retried
//   status    GET   the submit reply's `status_url`            Authorization, Accept                 the caller repeats
//   result    GET   the submit reply's `response_url`          Authorization, Accept                 the caller repeats
//   cancel    PUT   the submit reply's `cancel_url`            Authorization, Accept                 once
//   pricing   GET   https://api.fal.ai/v1/models/pricing?…     Authorization, Accept                 once per endpoint
//   download  GET   each `images[].url` of the result          none                                  with its result
//
// The key is the caller's `access.apiKey` and nothing else; it goes only to the two origins above, on requests that
// follow no redirect. The URLs of a job come from the submit's reply (the owner/alias form, which cannot be rebuilt
// from the endpoint: probes/fal-live-report.md A1), or from a log that kept them, and each is checked to be on the
// queue's origin before the key is sent to it. There is no upload: a reference image goes as a data URI (input.ts).
import { falError, falStatusError } from './errors.js';
import { falInput } from './input.js';
import { createPricing } from './pricing.js';
import type { MediaAccess, MediaFile, MediaProvider, MediaRead } from '../../contracts.js';
import { AgentError } from '../../errors.js';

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

  /** One keyed request. Rejects as `fetch` does; a body that is not JSON reads as `undefined`. */
  async function keyed(
    key: string,
    request: { method: string; url: string; body?: unknown; signal?: AbortSignal | undefined },
  ): Promise<Reply> {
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
      ...(request.signal === undefined ? {} : { signal: request.signal }),
    });
    const body: unknown = await response.json().catch(() => undefined);
    request.signal?.throwIfAborted();
    return { status: response.status, ok: response.ok, headers: response.headers, body };
  }

  /** A read: the reply, or `undefined` when the request failed at the connection. An abort rejects. */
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
      const response = await send(url.href, signal === undefined ? {} : { signal });
      if (!response.ok) return undefined;
      return new Uint8Array(await response.arrayBuffer());
    } catch {
      signal?.throwIfAborted();
      return undefined;
    }
  }

  return {
    async submit(access, request) {
      const key = keyOf(access);
      if (!ENDPOINT.test(request.endpoint) || request.endpoint.split('/').includes('..'))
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
        throw new AgentError('transient', 'the submit to fal failed at the connection', {
          cause: error,
        });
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
        if (stated !== undefined) throw stated;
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
        if (stated !== undefined) throw stated;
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
      const cost = await pricing.cost(
        job.endpoint,
        reply.headers.get('x-fal-billable-units'),
        async (url) => {
          const priced = await keyed(key, { method: 'GET', url });
          return priced.ok ? priced.body : undefined;
        },
      );
      return { read: true, files, cost };
    },

    async cancel(access, job) {
      const key = keyOf(access);
      const url = queueUrl(job.cancelUrl, 'cancel URL', 'invalid');
      // 202 CANCELLATION_REQUESTED, 400 ALREADY_COMPLETED, 404 NOT_FOUND or no reply: the caller stops either way.
      await keyed(key, { method: 'PUT', url }).catch(() => undefined);
    },
  };
}
