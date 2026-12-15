// A `fetch` double for fal, for the unit tier: each kind of request the fal adapter can send has a list of replies,
// played in order with the last one repeating, and every request is kept with what it carried. The bodies it answers
// with are the live probes' captures (tests/fixtures/fal/probe.json and job-replies.json, `source: 'probe'`) and, where
// none was captured, the bodies fal's docs print (tests/fixtures/fal/docs.json, `source: 'docs'`). The storage
// replies (initiate, upload, sign) carry placeholder URLs: the probes redacted the real ones, which are signed.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import type { FalJobRef } from '../../src/providers/fal/media.js';
import { signalOf } from './request-signal.js';

export interface Frame {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly body?: unknown;
}

/** A reply whose body cannot be read whole: its stream fails after the first bytes, or never ends. */
export interface Broken {
  readonly status: number;
  readonly headers?: Readonly<Record<string, string>>;
  readonly broken: 'fails' | 'never ends';
  /** The bytes sent before the stream fails or stalls; `{"sta` by default. */
  readonly first?: Uint8Array;
}

/**
 * A reply: a frame, bytes for a download, a reply whose body cannot be read, `'throw'` for a `fetch` that fails at
 * the connection, or `'never'` for one that never settles, whatever its signal does.
 */
export type Reply =
  Frame | { readonly status: number; readonly bytes: Uint8Array } | Broken | 'throw' | 'never';

export type Kind =
  | 'submit'
  | 'status'
  | 'result'
  | 'cancel'
  | 'pricing'
  | 'download'
  | 'initiate'
  | 'upload'
  | 'sign';

export interface Sent {
  readonly kind: Kind;
  readonly method: string;
  readonly url: string;
  /** Every header the request carried, by value. */
  readonly headers: Readonly<Record<string, string>>;
  readonly redirect: string;
  readonly body?: unknown;
  /** The raw body, for a request whose body is not JSON (an upload's bytes). */
  readonly bytes?: Uint8Array;
  /** `Date.now()` when it was sent. */
  readonly at: number;
}

const FIXTURES = join(import.meta.dirname, '../fixtures');
const load = <T>(name: string): T =>
  JSON.parse(readFileSync(join(FIXTURES, 'fal', name), 'utf8')) as T;

type ProbeName =
  | 'submit'
  | 'statusInProgress'
  | 'statusCompleted'
  | 'result'
  | 'cancelRequested'
  | 'cancelCompleted'
  | 'failedMissing'
  | 'failedGreaterThan'
  | 'failedLiteralError'
  | 'failedFileDownload'
  | 'pricingSunburstEdit'
  | 'pricingOpenrouter';
type DocsName =
  | 'statusCompletedWithError'
  | 'requestError404'
  | 'generationTimeout504'
  | 'internalServerError500'
  | 'contentPolicy422'
  | 'noMediaGenerated422'
  | 'requestTimeout504'
  | 'rateLimited429'
  | 'clientCancelled499';

/** The captured replies (`source: 'probe'`). */
export const probe = load<{ frames: Record<ProbeName, Frame> }>('probe.json').frames;
/** The replies built from fal's docs (`source: 'docs'`). */
export const docs = load<{ frames: Record<DocsName, Frame> }>('docs.json').frames;

type JobReplyName =
  | 'inProgressResult400'
  | 'cancelRequested202'
  | 'statusNotFound404'
  | 'resultNotFound404'
  | 'statusInProgress202';
/** Status, result and cancel replies captured live (`source: 'probe'`); `inventedId` names no job of fal's. */
export const jobReplies = load<{ inventedId: string; frames: Record<JobReplyName, Frame> }>(
  'job-replies.json',
);

export const PIXEL = new Uint8Array(readFileSync(join(FIXTURES, 'pixel.png')));
/** Where the double serves the output the captured result names (the probe redacted the real URL). */
export const OUTPUT_URL = 'https://v3.fal.media/files/test/output.png';

/** The captured 200 result, its redacted output URL replaced by one the double serves. */
export function resultAt(url: string = OUTPUT_URL, frame: Frame = probe.result): Frame {
  const body = frame.body as { images: Record<string, unknown>[] };
  return { ...frame, body: { images: body.images.map((image) => ({ ...image, url })) } };
}

/** A reply with no body fal wrote: what a proxy or a dead route answers. */
export const bare = (status: number): Frame => ({ status, headers: {}, body: undefined });

const submitted = probe.submit.body as {
  request_id: string;
  status_url: string;
  response_url: string;
  cancel_url: string;
};
export const ENDPOINT = 'openai/gpt-image-2.5/sunburst/edit';
/** The job the captured submit reply names, as the adapter holds it. */
export const JOB: FalJobRef = {
  endpoint: ENDPOINT,
  providerJobId: submitted.request_id,
  responseUrl: submitted.response_url,
};
/** The URLs the captured submit reply names. */
export const JOB_URLS = {
  status: submitted.status_url,
  response: submitted.response_url,
  cancel: submitted.cancel_url,
};

/** Placeholders for the storage flow's URLs: the probes redacted the real ones, which carry signatures. */
export const UPLOAD = {
  fileUrl: 'https://v3b.fal.media/files/b/test/upload.png',
  uploadUrl: 'https://v3b.fal.media/files/upload/test-upload-slot',
  signedUrl: 'https://v3b.fal.media/files/b/test/upload.png?signature=placeholder',
};

export type Script = Partial<Record<Kind, readonly Reply[]>>;

export interface FalDouble {
  readonly fetch: typeof fetch;
  readonly sent: Sent[];
  of(kind: Kind): Sent[];
}

function kindOf(method: string, url: URL): Kind {
  if (url.hostname === 'rest.fal.ai') return 'initiate';
  if (url.hostname === 'api.fal.ai') return method === 'POST' ? 'sign' : 'pricing';
  if (url.hostname !== 'queue.fal.run') return method === 'PUT' ? 'upload' : 'download';
  if (method === 'POST') return 'submit';
  if (method === 'PUT') return 'cancel';
  return url.pathname.endsWith('/status') ? 'status' : 'result';
}

/** The default script: a job that is completed at its first status read, with one output and a price. */
export const HAPPY: Required<Script> = {
  submit: [probe.submit],
  status: [probe.statusCompleted],
  result: [resultAt()],
  cancel: [probe.cancelRequested],
  pricing: [probe.pricingSunburstEdit],
  download: [{ status: 200, bytes: PIXEL }],
  initiate: [
    {
      status: 200,
      headers: { 'content-type': 'application/json' },
      body: { file_url: UPLOAD.fileUrl, upload_url: UPLOAD.uploadUrl },
    },
  ],
  upload: [{ status: 200, headers: {} }],
  sign: [
    {
      status: 200,
      headers: { 'content-type': 'application/json' },
      body: { signed_url: UPLOAD.signedUrl },
    },
  ],
};

export function falDouble(script: Script = {}): FalDouble {
  const replies = { ...HAPPY, ...script };
  const played: Record<Kind, number> = {
    submit: 0,
    status: 0,
    result: 0,
    cancel: 0,
    pricing: 0,
    download: 0,
    initiate: 0,
    upload: 0,
    sign: 0,
  };
  const sent: Sent[] = [];
  const double: typeof fetch = async (input, init) => {
    const request = new Request(input, init);
    const kind = kindOf(request.method, new URL(request.url));
    const raw = new Uint8Array(await request.arrayBuffer());
    const text = new TextDecoder().decode(raw);
    let json: unknown;
    try {
      json = text === '' ? undefined : (JSON.parse(text) as unknown);
    } catch {
      json = undefined;
    }
    sent.push({
      kind,
      method: request.method,
      url: request.url,
      headers: Object.fromEntries(request.headers),
      redirect: request.redirect,
      ...(json === undefined ? {} : { body: json }),
      ...(raw.length > 0 && json === undefined ? { bytes: raw } : {}),
      at: Date.now(),
    });
    if (signalOf(input, init)?.aborted) throw new DOMException('aborted', 'AbortError');
    const list = replies[kind];
    const reply = list[Math.min(played[kind]++, list.length - 1)];
    if (reply === undefined) throw new Error(`the double has no ${kind} reply`);
    if (reply === 'throw') throw new TypeError('fetch failed');
    if (reply === 'never') return new Promise<Response>(() => undefined);
    if ('broken' in reply) {
      const { broken } = reply;
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(reply.first ?? new TextEncoder().encode('{"sta'));
          if (broken === 'fails') controller.error(new TypeError('terminated'));
        },
      });
      return new Response(body, { status: reply.status, headers: reply.headers ?? {} });
    }
    if ('bytes' in reply)
      return new Response(new Blob([new Uint8Array(reply.bytes)]), { status: reply.status });
    return new Response(reply.body === undefined ? null : JSON.stringify(reply.body), {
      status: reply.status,
      headers: reply.headers,
    });
  };
  return { fetch: double, sent, of: (kind) => sent.filter((request) => request.kind === kind) };
}

/** A `fetch` that holds every `method` request until `release`, then lets all through. */
export function gated(
  inner: typeof fetch,
  method: string,
): { fetch: typeof fetch; held: () => number; release: () => void } {
  let open = false;
  const waiting: (() => void)[] = [];
  return {
    fetch: async (input, init) => {
      if (!open && new Request(input, init).method === method)
        await new Promise<void>((resolve) => waiting.push(resolve));
      return inner(input, init);
    },
    held: () => waiting.length,
    release: () => {
      open = true;
      for (const resolve of waiting.splice(0)) resolve();
    },
  };
}

/** `count` copies of a reply. */
export const times = (count: number, reply: Reply): Reply[] =>
  Array.from({ length: count }, () => reply);
