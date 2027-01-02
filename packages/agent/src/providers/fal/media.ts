// fal's image adapter on its queue, over the package's own `fetch`: no client library, so nothing
// retries a submit behind the package and nothing reads the host's environment. Every request it can send, each with
// `x-app-fal-disable-fallback: 1`, so fal never serves a job on another model than the one asked:
//
//   initiate  POST  https://rest.fal.ai/storage/upload/initiate      key, lifetime and ACL header   mediaFailMs
//   upload    PUT   the initiate reply's `upload_url`                no key                         mediaUploadMs
//   sign      POST  https://api.fal.ai/v1/storage/files/sign?url=…   key                            mediaFailMs
//   submit    POST  https://queue.fal.run/<endpoint>                 key                            never retried
//   status    GET   <response_url>/status                            key                            one per poll
//   result    GET   <response_url>                                   key                            one per poll
//   pricing   GET   https://api.fal.ai/v1/models/pricing?…           key                            until one is read
//   download  GET   each `images[].url` of the result                no key                         the stall rule
//   cancel    PUT   <response_url>/cancel                            key                            once
//
// The key is the caller's `access.apiKey` and nothing else; it goes only to the three keyed origins above, on
// requests that follow no redirect. A job's URLs are its submit reply's `response_url` with `/status` and `/cancel`
// (as fal's replies carry it live), carried by the job's id and checked to be on the queue's origin before the key is
// sent to it, so no id can send the key elsewhere.
//
// A reference given as bytes is uploaded by fal's storage flow, private (`initial_acl` forbid) and kept for
// `mediaUploadLifetimeS`, then signed for each submit for `mediaUploadReuseS`: one upload serves every
// call waiting on the same bytes, and is reused while it has `mediaUploadReuseS` of its life left. A link passes as
// it is, `https:` only, and is never quoted in an error, an id or `meta`. A submit refused before it was sent, after
// an upload or a sign that failed, or after a connection that failed with a cause on the never-sent list, carries
// `sent: false`.
//
// Every request has an end (`bounded`): one whose reply, body included, has not been read in its bound is given up
// and is a request without a reply, as one that failed at the connection is. A download's bound is the stall rule:
// no byte for `mediaFailMs`. Every request but the submit and the cancel also ends with its caller's signal;
// once a submit is sent fal may have taken the job, so it is waited for. A request ended before its reply is held to
// that reply, whose body is then cancelled, or to `abortHoldMs`, so no HTTP/2 stream is reset while it is being sent
// (src/held-fetch.ts).
import { fromBase64Url, toBase64Url } from '../../base64url.js';
import type {
  Cost,
  MediaAccess,
  MediaAdapter,
  MediaJobRef,
  MediaOutput,
  MediaPoll,
} from '../../contracts.js';
import { defaults } from '../../declarations/defaults.js';
import { AgentError, PollFailure, SubmitUnanswered } from '../../errors.js';
import { heldFetch } from '../../held-fetch.js';
import { neverSent, unsent } from '../../media-sent.js';
import { falError, falStatusError } from './errors.js';
import { checkFalInput, falInput, imageType } from './input.js';
import { createPricing } from './pricing.js';

const QUEUE_ORIGIN = 'https://queue.fal.run';
const INITIATE_URL = 'https://rest.fal.ai/storage/upload/initiate';
const SIGN_URL = 'https://api.fal.ai/v1/storage/files/sign';
const NO_FALLBACK = { 'x-app-fal-disable-fallback': '1' } as const;
const ID_VERSION = '1';

/** An endpoint id: path segments of letters, digits, dots, dashes and underscores, none of them `.` or `..`. */
const ENDPOINT = /^[A-Za-z0-9_-][A-Za-z0-9._-]*(\/[A-Za-z0-9_-][A-Za-z0-9._-]*)*$/;

/** A fal job as the adapter holds it: the submit reply's `response_url`, from which every later URL is made. */
export interface FalJobRef extends MediaJobRef {
  readonly responseUrl: string;
}

export interface FalMediaOptions {
  /**
   * The `fetch` every request goes through; the runtime's own by default. A request ended before its reply sees its
   * signal end at that reply or `abortHoldMs` later (src/held-fetch.ts).
   */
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

const text = (value: unknown): string | undefined =>
  typeof value === 'string' && value !== '' ? value : undefined;

const seconds = (ms: number): string => String(ms / 1000);

function keyOf(access: MediaAccess | undefined): string | undefined {
  const key: unknown = access?.apiKey;
  return typeof key === 'string' && key !== '' ? key : undefined;
}

const NO_KEY = 'a fal call needs the key passed in code as access.apiKey';

/** `url` parsed when it is exactly on the queue's origin, with no credentials; else undefined. */
function onQueue(url: unknown): URL | undefined {
  if (typeof url !== 'string' || !URL.canParse(url)) return undefined;
  const parsed = new URL(url);
  if (parsed.origin !== QUEUE_ORIGIN || parsed.username !== '' || parsed.password !== '')
    return undefined;
  return parsed;
}

/** The job's response URL, refused `invalid` unless it is on the queue's origin: the key is sent nowhere else. */
function responseOf(job: MediaJobRef): string {
  const url = (job as Partial<FalJobRef>).responseUrl;
  if (onQueue(url) === undefined)
    throw new AgentError('invalid', `the job's response URL is not on ${QUEUE_ORIGIN}`);
  return url!;
}

/** `url` parsed when it is `https:`; else undefined. */
const httpsUrl = (url: unknown): URL | undefined => {
  if (typeof url !== 'string' || !URL.canParse(url)) return undefined;
  const parsed = new URL(url);
  return parsed.protocol === 'https:' ? parsed : undefined;
};

/** Why `bounded` gave a request up: no reply was read in its bound. */
class NoReply extends Error {}

/**
 * Runs one request to its end: its reply read, `signal` aborted, or `ms` gone by, whichever comes first. The request
 * gets a signal that aborts in the last two cases, and the wait ends then whether or not the request heeds it, so a
 * `fetch` or a body read that ignores its signal holds nothing. Rejects with the signal's reason on an abort and with
 * `NoReply` on the bound; leaves no timer and no listener.
 */
async function bounded<T>(
  signal: AbortSignal | undefined,
  ms: number,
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
  const timer = setTimeout(() => giveUp(new NoReply()), ms);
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

/** The package's `aborted` for an abort of `signal`, keeping an `aborted` reason the caller gave. */
const abortedBy = (signal: AbortSignal): AgentError => {
  const reason: unknown = signal.reason;
  return reason instanceof AgentError && reason.kind === 'aborted'
    ? reason
    : new AgentError('aborted', 'the fal call was ended by its signal');
};

/** A request's failure as the package's error: the signal's `aborted`, else `transient`, naming the step. */
function failedAt(
  at: { readonly step: string; readonly ms: number; readonly signal?: AbortSignal | undefined },
  thrown: unknown,
): AgentError {
  const { step, ms, signal } = at;
  if (signal?.aborted) return abortedBy(signal);
  if (thrown instanceof AgentError) return thrown;
  return new AgentError(
    'transient',
    thrown instanceof NoReply
      ? `the ${step} to fal had no reply in ${seconds(ms)} s`
      : `the ${step} to fal failed at the connection`,
    { cause: thrown },
  );
}

/**
 * fal's `Retry-After` on a 429 or 503, in milliseconds: delay-seconds, or an HTTP date (each of its forms opens with a
 * day name), one already passed being 0. Undefined on any other status, or for a header that is neither.
 */
function retryAfterOf(reply: { readonly status: number; readonly headers: Headers }) {
  if (reply.status !== 429 && reply.status !== 503) return undefined;
  const header = reply.headers.get('retry-after')?.trim() ?? '';
  if (/^\d+$/.test(header)) return Number(header) * 1000;
  if (!/^[A-Za-z]{3}/.test(header)) return undefined;
  const at = Date.parse(header);
  return Number.isNaN(at) ? undefined : Math.max(0, at - Date.now());
}

/** `error` carrying the reply's `Retry-After`, when it has one. */
function withRetryAfter(
  error: AgentError,
  reply: { readonly status: number; readonly headers: Headers },
): AgentError {
  const retryAfterMs = retryAfterOf(reply);
  return retryAfterMs === undefined
    ? error
    : new AgentError(error.kind, error.message, {
        ...(error.reason === undefined ? {} : { reason: error.reason }),
        retryAfterMs,
      });
}

/** A reply that is not ok, as the error fal's body states, or its status alone, with its `Retry-After`. */
const statedBy = (reply: Reply): AgentError =>
  withRetryAfter(falError(reply.status, reply.body) ?? falStatusError(reply.status), reply);

/** Some bytes to upload, with their media type. */
interface Bytes {
  readonly data: Uint8Array;
  readonly type: string;
}

/** An upload of some bytes: its file's URL once it is made, and until when it is reused. */
export interface Upload {
  made?: Promise<string>;
  /** Aborted once every call waiting on it has ended before it was made. */
  readonly ender: AbortController;
  waiting: number;
  done: boolean;
  /** Infinity until it is made. */
  reuseUntil: number;
}

/**
 * An adapter's uploads, by key and the bytes' SHA-256. One past its reuse, or ended because every call waiting on it
 * ended, is never joined; every one past its reuse is dropped at each insert, so the table holds no dead upload.
 */
export class UploadTable {
  private readonly entries = new Map<string, Upload>();

  get size(): number {
    return this.entries.size;
  }

  /** The upload a call on `cacheKey` joins, or undefined; one past its reuse or ended is dropped. */
  live(cacheKey: string, now: number): Upload | undefined {
    const entry = this.entries.get(cacheKey);
    if (entry !== undefined && (now > entry.reuseUntil || entry.ender.signal.aborted)) {
      this.entries.delete(cacheKey);
      return undefined;
    }
    return entry;
  }

  add(cacheKey: string, upload: Upload, now: number): void {
    for (const [key, entry] of this.entries) if (now > entry.reuseUntil) this.entries.delete(key);
    this.entries.set(cacheKey, upload);
  }

  /** Drops `upload`, unless another has taken its place. */
  drop(cacheKey: string, upload: Upload): void {
    if (this.entries.get(cacheKey) === upload) this.entries.delete(cacheKey);
  }
}

async function sha256(data: Uint8Array): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new Uint8Array(data)));
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export function createFalMedia(options: FalMediaOptions = {}): MediaAdapter {
  // The runtime's `fetch` is looked up at each call, so nothing is bound at load. A request ended before its reply
  // is held to that reply (src/held-fetch.ts).
  const send: typeof fetch = heldFetch(
    options.fetch ?? ((input, init) => fetch(input, init)),
    defaults.abortHoldMs,
  );
  const pricing = createPricing();
  const uploads = new UploadTable();

  /**
   * One keyed request, bounded. Rejects as `fetch` does, and likewise when the reply's body cannot be read to its
   * end: a reply cut off is no reply. A body that is read and is not JSON reads as `undefined`.
   */
  function keyed(
    key: string,
    request: {
      method: string;
      url: string;
      body?: unknown;
      headers?: Readonly<Record<string, string>>;
      signal?: AbortSignal | undefined;
      ms?: number;
    },
  ): Promise<Reply> {
    return bounded(request.signal, request.ms ?? defaults.mediaFailMs, async (signal) => {
      const response = await send(request.url, {
        method: request.method,
        headers: {
          Authorization: `Key ${key}`,
          Accept: 'application/json',
          ...(request.body === undefined ? {} : { 'Content-Type': 'application/json' }),
          ...NO_FALLBACK,
          ...request.headers,
        },
        // A redirect is never followed with the key: a 3xx is a reply fal did not write.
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

  // ---- references ----

  /** Uploads `data` by fal's storage flow: initiate, then the PUT; its file's URL. */
  async function upload(key: string, bytes: Bytes, signal: AbortSignal) {
    const { data, type } = bytes;
    const reuseUntil =
      Date.now() + (defaults.mediaUploadLifetimeS - defaults.mediaUploadReuseS) * 1000;
    let initiated: Reply;
    try {
      initiated = await keyed(key, {
        method: 'POST',
        url: INITIATE_URL,
        body: { content_type: type, file_name: `reference.${type.split('/')[1] ?? 'bin'}` },
        headers: {
          'X-Fal-Object-Lifecycle-Preference': JSON.stringify({
            expiration_duration_seconds: defaults.mediaUploadLifetimeS,
            initial_acl: { default: 'forbid' },
          }),
        },
        signal,
      });
    } catch (thrown) {
      throw failedAt({ step: 'upload', ms: defaults.mediaFailMs, signal }, thrown);
    }
    if (!initiated.ok) throw statedBy(initiated);
    const body = isRecord(initiated.body) ? initiated.body : {};
    const fileUrl = httpsUrl(body['file_url']);
    const slot = httpsUrl(body['upload_url']);
    if (fileUrl === undefined || slot === undefined)
      throw new AgentError('unknown', "fal's upload reply names no https file and upload URLs");
    let put: Response;
    try {
      put = await bounded(signal, defaults.mediaUploadMs, async (ending) => {
        const response = await send(slot.href, {
          method: 'PUT',
          headers: { 'Content-Type': type, ...NO_FALLBACK },
          body: new Uint8Array(data),
          signal: ending,
        });
        await response.arrayBuffer();
        return response;
      });
    } catch (thrown) {
      throw failedAt({ step: 'upload', ms: defaults.mediaUploadMs, signal }, thrown);
    }
    if (!put.ok) throw withRetryAfter(falStatusError(put.status), put);
    return { fileUrl: fileUrl.href, reuseUntil };
  }

  /**
   * The file URL of `bytes` uploaded: one upload in flight serves every call on the same bytes and key, and a made
   * one is reused while it has `mediaUploadReuseS` of its life left. A call's signal ends its own wait; the upload
   * ends once every call waiting on it has. A failed upload is not kept.
   */
  async function uploaded(
    key: string,
    bytes: Bytes,
    signal: AbortSignal | undefined,
  ): Promise<{ readonly fileUrl: string; readonly reuseUntil: number }> {
    const cacheKey = `${key}\n${await sha256(bytes.data)}`;
    let entry = uploads.live(cacheKey, Date.now());
    if (entry === undefined) {
      const created: Upload = {
        ender: new AbortController(),
        waiting: 0,
        done: false,
        reuseUntil: Infinity,
      };
      created.made = (async (): Promise<string> => {
        try {
          const made = await upload(key, bytes, created.ender.signal);
          created.done = true;
          created.reuseUntil = made.reuseUntil;
          return made.fileUrl;
        } catch (thrown) {
          uploads.drop(cacheKey, created);
          throw thrown;
        }
      })();
      uploads.add(cacheKey, created, Date.now());
      entry = created;
    }
    const waited = entry;
    waited.waiting += 1;
    try {
      const fileUrl = await raced(waited.made!, signal);
      return { fileUrl, reuseUntil: waited.reuseUntil };
    } catch (thrown) {
      if (signal?.aborted) throw abortedBy(signal);
      throw thrown;
    } finally {
      waited.waiting -= 1;
      if (waited.waiting === 0 && !waited.done)
        waited.ender.abort(new AgentError('aborted', 'every call waiting on the upload ended'));
    }
  }

  /** A link to the private file `fileUrl` that lasts `mediaUploadReuseS`, signed for one submit. */
  async function signed(key: string, fileUrl: string, signal: AbortSignal | undefined) {
    let reply: Reply;
    try {
      reply = await keyed(key, {
        method: 'POST',
        url: `${SIGN_URL}?url=${encodeURIComponent(fileUrl)}`,
        body: { expiration_seconds: defaults.mediaUploadReuseS },
        signal,
      });
    } catch (thrown) {
      throw failedAt({ step: 'sign request', ms: defaults.mediaFailMs, signal }, thrown);
    }
    if (!reply.ok) throw statedBy(reply);
    const link = httpsUrl(isRecord(reply.body) ? reply.body['signed_url'] : undefined);
    if (link === undefined) throw new AgentError('unknown', "fal's sign reply names no https link");
    return link.href;
  }

  /**
   * Each reference as the URL the submit carries, in order: a link as it is, bytes uploaded and signed. Every upload
   * is made before the first sign, so no signed link ages while a later upload runs; an upload whose reuse ran out
   * meanwhile is made again before its sign, so no link outlives its file.
   */
  async function referenceUrls(
    key: string,
    images: readonly (Uint8Array | URL)[],
    signal: AbortSignal | undefined,
  ): Promise<string[]> {
    const files: (
      URL | { readonly bytes: Bytes; made: { fileUrl: string; reuseUntil: number } }
    )[] = [];
    for (const image of images) {
      if (image instanceof URL) {
        files.push(image);
        continue;
      }
      // `checkFalInput` refused bytes of no type it reads.
      const bytes = { data: image, type: imageType(image)! };
      files.push({ bytes, made: await uploaded(key, bytes, signal) });
    }
    const urls: string[] = [];
    for (const file of files) {
      if (file instanceof URL) {
        urls.push(file.href);
        continue;
      }
      if (Date.now() > file.made.reuseUntil) file.made = await uploaded(key, file.bytes, signal);
      urls.push(await signed(key, file.made.fileUrl, signal));
    }
    return urls;
  }

  // ---- reads ----

  /** What a job cost, from the units the reply that ended it bills; `unknown` when no price is read. */
  function costOf(
    key: string,
    reply: Reply,
    of: { readonly endpoint: string; readonly signal?: AbortSignal | undefined },
  ): Promise<Cost> {
    const { endpoint, signal } = of;
    return pricing.cost(
      { endpoint, units: reply.headers.get('x-fal-billable-units') },
      async (url, ending) => {
        const priced = await keyed(key, { method: 'GET', url, signal: ending });
        return priced.ok ? priced.body : undefined;
      },
      signal,
    );
  }

  /** One keyed read of a poll; a read with no reply fails the poll with no reply, an abort rejects `aborted`. */
  async function pollRead(
    key: string,
    url: string,
    signal: AbortSignal | undefined,
  ): Promise<Reply> {
    try {
      return await keyed(key, { method: 'GET', url, signal });
    } catch (thrown) {
      if (signal?.aborted) throw abortedBy(signal);
      throw new PollFailure(
        'transient',
        thrown instanceof NoReply
          ? `fal gave no reply in ${seconds(defaults.mediaFailMs)} s`
          : 'the read from fal failed at the connection',
        { replied: false, cause: thrown },
      );
    }
  }

  /** A reply that fails the read and says nothing final of the job. */
  const unanswered = (reply: Reply): PollFailure => {
    const stated = statedBy(reply);
    return new PollFailure(stated.kind, stated.message, {
      replied: true,
      ...(stated.reason === undefined ? {} : { reason: stated.reason }),
      ...(stated.retryAfterMs === undefined ? {} : { retryAfterMs: stated.retryAfterMs }),
    });
  };

  /** The result read: the job's final answer, or in progress for a reply that is the job's queue status. */
  async function result(
    key: string,
    job: MediaJobRef,
    read: { readonly responseUrl: string; readonly signal: AbortSignal | undefined },
  ): Promise<MediaPoll> {
    const { responseUrl, signal } = read;
    const reply = await pollRead(key, responseUrl, signal);
    if (reply.ok) {
      const images = isRecord(reply.body) ? reply.body['images'] : undefined;
      if (!Array.isArray(images) || images.length === 0)
        throw new PollFailure('unknown', "fal's result names no images", { replied: true });
      const files = (images as unknown[]).map((image, at): MediaOutput => {
        const url = isRecord(image) ? httpsUrl(image['url']) : undefined;
        const type = isRecord(image) ? text(image['content_type']) : undefined;
        if (!isRecord(image) || url === undefined || type === undefined)
          throw new PollFailure(
            'unknown',
            `fal's result names no https URL and type for image ${String(at)}`,
            {
              replied: true,
            },
          );
        const width = image['width'];
        const height = image['height'];
        return {
          url: url.href,
          type,
          ...(typeof width === 'number' ? { width } : {}),
          ...(typeof height === 'number' ? { height } : {}),
        };
      });
      return {
        status: 'finished',
        files,
        cost: await costOf(key, reply, { endpoint: job.endpoint, signal }),
      };
    }
    return notOk(key, job, { reply, signal });
  }

  /**
   * A result read answered with a status that is not ok: fal's error body is the job's final answer, but at 401,
   * 403 and 429, which are the caller's key, account or rate; any other reply fails the read. The shape decides,
   * never the wording: a reply that carries the job's own `request_id` and queue URLs is a queue status and leaves
   * the job in progress.
   */
  async function notOk(
    key: string,
    job: MediaJobRef,
    read: { readonly reply: Reply; readonly signal: AbortSignal | undefined },
  ): Promise<MediaPoll> {
    const { reply, signal } = read;
    const body = isRecord(reply.body) ? reply.body : undefined;
    // A read of a job still running answers with the job's own queue status, not fal's error body.
    if (
      reply.status === 400 &&
      body?.['request_id'] === job.providerJobId &&
      onQueue(body['response_url']) !== undefined
    )
      return { status: 'in_progress' };
    if (reply.status === 401 || reply.status === 403 || reply.status === 429)
      throw unanswered(reply);
    const stated = falError(reply.status, reply.body);
    // A reply fal did not write says nothing of the job: the read failed.
    if (stated === undefined) throw unanswered(reply);
    const billed = reply.status < 500 && reply.headers.get('x-fal-billable-units') !== null;
    const cost: Cost = billed
      ? await costOf(key, reply, { endpoint: job.endpoint, signal })
      : { source: 'unknown' };
    return { status: 'failed', error: stated, cost };
  }

  // ---- a download ----

  /** The file's bytes; no byte for `mediaFailMs` is a stall, `transient`. */
  async function download(url: string, signal: AbortSignal | undefined): Promise<Uint8Array> {
    signal?.throwIfAborted();
    const ender = new AbortController();
    let giveUp: (reason: Error) => void = () => undefined;
    const givenUp = new Promise<never>((_resolve, reject) => {
      giveUp = (reason) => {
        ender.abort(reason);
        reject(reason);
      };
    });
    givenUp.catch(() => undefined);
    let timer = setTimeout(() => giveUp(new NoReply()), defaults.mediaFailMs);
    const byte = (): void => {
      clearTimeout(timer);
      timer = setTimeout(() => giveUp(new NoReply()), defaults.mediaFailMs);
    };
    const aborted = (): void => giveUp(signal?.reason as Error);
    signal?.addEventListener('abort', aborted, { once: true });
    try {
      const fetched = send(url, { headers: { ...NO_FALLBACK }, signal: ender.signal });
      fetched.catch(() => undefined);
      const response = await Promise.race([fetched, givenUp]);
      if (response.status === 404 || response.status === 410)
        throw new AgentError('invalid', 'the provider no longer holds this file');
      if (!response.ok)
        throw new AgentError('transient', `the file's host answered ${String(response.status)}`);
      const chunks: Uint8Array[] = [];
      if (response.body !== null) {
        const reader: ReadableStreamDefaultReader<Uint8Array> = response.body.getReader();
        for (;;) {
          const read = reader.read();
          read.catch(() => undefined);
          const { done, value } = await Promise.race([read, givenUp]);
          if (done) break;
          byte();
          chunks.push(value);
        }
      }
      const out = new Uint8Array(chunks.reduce((sum, chunk) => sum + chunk.length, 0));
      let at = 0;
      for (const chunk of chunks) {
        out.set(chunk, at);
        at += chunk.length;
      }
      return out;
    } catch (thrown) {
      if (signal?.aborted) throw abortedBy(signal);
      if (thrown instanceof AgentError) throw thrown;
      throw new AgentError(
        'transient',
        thrown instanceof NoReply
          ? `the file's host sent no byte in ${seconds(defaults.mediaFailMs)} s`
          : "the file's download failed at the connection",
        { cause: thrown },
      );
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', aborted);
    }
  }

  return {
    kinds: ['image'],

    async link(access, picture, signal) {
      const key = keyOf(access);
      if (key === undefined) throw new AgentError('auth', NO_KEY, { sent: false });
      try {
        const bytes = { data: picture.data, type: picture.mediaType };
        const made = await uploaded(key, bytes, signal);
        return new URL(await signed(key, made.fileUrl, signal));
      } catch (thrown) {
        throw unsent(
          thrown instanceof AgentError
            ? thrown
            : new AgentError('unknown', thrown instanceof Error ? thrown.message : String(thrown)),
        );
      }
    },

    async submit(access, request) {
      const key = keyOf(access);
      if (key === undefined) throw new AgentError('auth', NO_KEY, { sent: false });
      let body: Record<string, unknown>;
      try {
        if (request.kind !== 'image')
          throw new AgentError(
            'invalid',
            `fal's adapter serves image, not ${String(request.kind)}`,
          );
        if (!ENDPOINT.test(request.endpoint))
          throw new AgentError('invalid', `'${request.endpoint}' is not a fal endpoint id`);
        checkFalInput(request);
        body = falInput(
          request,
          await referenceUrls(key, request.input.images ?? [], request.signal),
        );
        // A signal that ended during the uploads sends no submit.
        if (request.signal?.aborted) throw abortedBy(request.signal);
      } catch (thrown) {
        const error =
          thrown instanceof AgentError
            ? thrown
            : new AgentError('unknown', thrown instanceof Error ? thrown.message : String(thrown));
        throw unsent(error);
      }
      let reply: Reply;
      try {
        reply = await keyed(key, {
          method: 'POST',
          url: `${QUEUE_ORIGIN}/${request.endpoint}`,
          body,
        });
      } catch (error) {
        // A connection that was never made sent nothing.
        if (neverSent(error))
          throw new AgentError('transient', 'the submit to fal could not connect', {
            sent: false,
            cause: error,
          });
        // Whether fal took the job is not known, and a second submit could be a second bill: it is not retried.
        throw new SubmitUnanswered(
          error instanceof NoReply
            ? `the submit to fal had no reply in ${seconds(defaults.mediaFailMs)} s`
            : 'the submit to fal failed at the connection',
          error,
        );
      }
      if (!reply.ok) throw statedBy(reply);
      const made = isRecord(reply.body) ? reply.body : {};
      const requestId = text(made['request_id']);
      const responseUrl = onQueue(made['response_url']);
      if (requestId === undefined || responseUrl === undefined)
        throw new AgentError(
          'unknown',
          `fal's submit reply names no job with a response URL on ${QUEUE_ORIGIN}`,
        );
      const job: FalJobRef = {
        endpoint: request.endpoint,
        providerJobId: requestId,
        responseUrl: responseUrl.href,
      };
      return job;
    },

    async poll(access, job, options) {
      const responseUrl = responseOf(job);
      const key = keyOf(access);
      if (key === undefined) throw new PollFailure('auth', NO_KEY, { replied: false });
      const signal = options?.signal;
      const reply = await pollRead(key, `${responseUrl}/status`, signal);
      const status = isRecord(reply.body) ? reply.body['status'] : undefined;
      if (reply.ok) {
        if (status === 'IN_QUEUE' || status === 'IN_PROGRESS') return { status: 'in_progress' };
        // A failed job's status is a plain COMPLETED: its outcome is its result's.
        if (status === 'COMPLETED') return result(key, job, { responseUrl, signal });
        throw new PollFailure('unknown', "fal's status reply names no status the queue documents", {
          replied: true,
        });
      }
      // A status read never holds the outcome. A request fal does not hold has a status of NOT_FOUND; it and fal's
      // error body send the result read, whose answer is the outcome. 401, 403 and 429 are the caller's key,
      // account or rate and fail the read.
      const keyFault = reply.status === 401 || reply.status === 403 || reply.status === 429;
      const notHeld = reply.status === 404 && status === 'NOT_FOUND';
      if (notHeld || (!keyFault && falError(reply.status, reply.body) !== undefined))
        return result(key, job, { responseUrl, signal });
      throw unanswered(reply);
    },

    async fetchFile(_access, _job, { file, signal }) {
      if (httpsUrl(file.url) === undefined)
        throw new AgentError('invalid', 'the file is not on an https URL');
      return download(file.url, signal);
    },

    async cancel(access, job) {
      const responseUrl = responseOf(job);
      const key = keyOf(access);
      if (key === undefined) throw new AgentError('auth', NO_KEY);
      // 202 CANCELLATION_REQUESTED, 400 ALREADY_COMPLETED or 404 NOT_FOUND: any reply is the cancel's end.
      try {
        await keyed(key, { method: 'PUT', url: `${responseUrl}/cancel` });
      } catch (thrown) {
        throw failedAt({ step: 'cancel', ms: defaults.mediaFailMs }, thrown);
      }
    },

    encodeId(job) {
      const payload = { e: job.endpoint, r: responseOf(job) };
      return { v: ID_VERSION, payload: toBase64Url(JSON.stringify(payload)) };
    },

    decodeId({ v, payload }) {
      if (v !== ID_VERSION)
        throw new AgentError('invalid', `fal job id version ${v} is not one this build reads`);
      let parsed: unknown;
      try {
        parsed = JSON.parse(fromBase64Url(payload));
      } catch {
        throw new AgentError('invalid', 'the fal job id carries no job');
      }
      const { e, r } = isRecord(parsed) ? parsed : {};
      if (typeof e !== 'string' || !ENDPOINT.test(e))
        throw new AgentError('invalid', 'the fal job id names no endpoint');
      const url = onQueue(r);
      const requestId = url?.pathname.split('/').pop();
      if (url === undefined || requestId === undefined || requestId === '')
        throw new AgentError('invalid', `the fal job id names no request on ${QUEUE_ORIGIN}`);
      const job: FalJobRef = { endpoint: e, providerJobId: requestId, responseUrl: url.href };
      return job;
    },
  };
}

/** `work`, given up when `signal` aborts: its rejection then is the signal's reason. */
async function raced<T>(work: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (signal === undefined) return work;
  // A wait given up on may still fail later: that failure is nobody's.
  work.catch(() => undefined);
  let ended: () => void = () => undefined;
  const stopped = new Promise<never>((_resolve, reject) => {
    ended = () => reject(signal.reason as Error);
  });
  if (signal.aborted) ended();
  signal.addEventListener('abort', ended, { once: true });
  try {
    return await Promise.race([work, stopped]);
  } finally {
    signal.removeEventListener('abort', ended);
  }
}
