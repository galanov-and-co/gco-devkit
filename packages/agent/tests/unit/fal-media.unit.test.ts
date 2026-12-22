// fal's image adapter (src/providers/fal/media.ts) over the package's own `fetch`, on a double answering with the
// probes' captured replies and, where none was captured, fal's documented ones: one submit, never retried, after
// each bytes reference is uploaded by fal's storage flow (private, with its lifetime) and signed for the submit; one
// poll that reads the status and, once fal is done, the result; the files fetched under the stall rule; one cancel;
// the job's id payload with its origin check; `x-app-fal-disable-fallback: 1` on every request; and `sent: false`
// where no submit left.
import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from 'vitest';

import type { MediaAdapter, MediaInput, MediaRequest } from '../../src/contracts.js';
import { defaults } from '../../src/declarations/defaults.js';
import { AgentError, PollFailure, SubmitUnanswered } from '../../src/errors.js';
import {
  UploadTable,
  createFalMedia,
  type FalJobRef,
  type Upload,
} from '../../src/providers/fal/media.js';
import {
  ENDPOINT,
  HAPPY,
  JOB,
  JOB_URLS,
  OUTPUT_URL,
  PIXEL,
  UPLOAD,
  bare,
  docs,
  falDouble,
  jobReplies,
  probe,
  resultAt,
  type FalDouble,
  type Frame,
  type Kind,
  type Script,
} from '../fake/fal-queue.js';

const KEY = 'the-passed-key';
const ACCESS = { apiKey: KEY };
const LINK = 'https://assets.example/ref.png?X-Amz-Signature=secret-part';
const NO_FALLBACK = { 'x-app-fal-disable-fallback': '1' };

const request = (input: MediaInput, extra: Partial<MediaRequest> = {}): MediaRequest => ({
  kind: 'image',
  endpoint: ENDPOINT,
  effort: 'low',
  input,
  ...extra,
});
const BYTES = request({ prompt: 'Redraw it.', images: [PIXEL], size: 'square' });
const LINKED = request({ prompt: 'Redraw it.', images: [new URL(LINK)] });

const DECOYS = ['FAL_KEY', 'OPENROUTER_API_KEY', 'OPENAI_API_KEY'] as const;
const saved = new Map<string, string | undefined>();
beforeEach(() => {
  for (const name of DECOYS) {
    saved.set(name, process.env[name]);
    process.env[name] = `decoy-${name}`;
  }
});
afterEach(() => {
  for (const name of DECOYS) {
    const value = saved.get(name);
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  vi.useRealTimers();
});

function fakeClock(): void {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  vi.setSystemTime(0);
}

const on = (script: Script = {}): { double: FalDouble; adapter: MediaAdapter } => {
  const double = falDouble(script);
  return { double, adapter: createFalMedia({ fetch: double.fetch }) };
};

/**
 * Waits until `double` has seen a request of `kind`. The upload cache's SHA-256 is Web Crypto's, which settles off the
 * event loop's timers, so a fake clock moved before it settles moves no request's bound.
 */
async function reached(double: FalDouble, kind: Kind): Promise<void> {
  // By the clock, not by turns: the digest before an upload runs on another thread, and a busy machine delays it.
  const deadline = performance.now() + 4000;
  while (double.of(kind).length === 0) {
    if (performance.now() > deadline) throw new Error(`no ${kind} request was sent`);
    await new Promise((resolve) => setImmediate(resolve));
  }
}

/** What a call rejected with. */
async function rejection(promise: Promise<unknown>): Promise<AgentError> {
  const thrown: unknown = await promise.then(
    () => {
      throw new Error('the call did not reject');
    },
    (error: unknown) => error,
  );
  if (!(thrown instanceof AgentError)) throw thrown as Error;
  return thrown;
}

/** A connection failure whose cause carries `code`, as Node's `fetch` throws one. */
function connectionFailure(code: string, nested = false): TypeError {
  const inner = Object.assign(new Error(`getaddrinfo ${code} example`), { code });
  const cause = nested ? new AggregateError([inner], 'all attempts failed') : inner;
  return new TypeError('fetch failed', { cause });
}

/** A `fetch` that throws `error` for every request of `kind` and passes the rest to the double. */
function failing(double: FalDouble, kind: Kind, error: Error): typeof fetch {
  return (input, init) => {
    const method = init?.method ?? 'GET';
    const url = new URL(String(input instanceof Request ? input.url : input));
    const submit = kind === 'submit' && method === 'POST' && url.hostname === 'queue.fal.run';
    const initiate = kind === 'initiate' && url.hostname === 'rest.fal.ai';
    return submit || initiate ? Promise.reject(error) : double.fetch(input, init);
  };
}

const job = (id: string = JOB.providerJobId): FalJobRef => ({
  endpoint: ENDPOINT,
  providerJobId: id,
  responseUrl: `https://queue.fal.run/openai/gpt-image-2.5/requests/${id}`,
});

describe('the submit with a link', () => {
  it('is one POST carrying the link as it is, the key, no num_images and the no-fallback header', async () => {
    const { double, adapter } = on();
    const accepted = await adapter.submit(ACCESS, LINKED);
    expect(accepted).toEqual(JOB);
    expect(double.sent.map((sent) => sent.kind)).toEqual(['submit']);
    const [submit] = double.of('submit');
    expect(submit!.url).toBe(`https://queue.fal.run/${ENDPOINT}`);
    expect(submit!.redirect).toBe('manual');
    expect(submit!.headers).toMatchObject({
      authorization: `Key ${KEY}`,
      accept: 'application/json',
      'content-type': 'application/json',
      ...NO_FALLBACK,
    });
    expect(submit!.body).toEqual({ prompt: 'Redraw it.', image_urls: [LINK], quality: 'low' });
    expect(submit!.body).not.toHaveProperty('num_images');
  });

  it.each([
    'http://assets.example/ref.png',
    'data:image/png;base64,AAAA',
    'ftp://assets.example/x',
  ])(
    'refuses %s as invalid, sent: false, with no request and the link in no message',
    async (link) => {
      const { double, adapter } = on();
      const error = await rejection(
        adapter.submit(ACCESS, request({ prompt: 'p', images: [new URL(link)] })),
      );
      expect(error).toMatchObject({ kind: 'invalid', sent: false });
      expect(error.message).not.toContain(link);
      expect(double.sent).toEqual([]);
    },
  );
});

describe('the submit with bytes', () => {
  it('uploads them privately with their lifetime, signs the file for the submit and sends the signed link', async () => {
    const { double, adapter } = on();
    await adapter.submit(ACCESS, BYTES);
    expect(double.sent.map((sent) => sent.kind)).toEqual(['initiate', 'upload', 'sign', 'submit']);
    const [initiate, upload, sign, submit] = double.sent;
    expect(initiate!.method).toBe('POST');
    expect(initiate!.url).toBe('https://rest.fal.ai/storage/upload/initiate');
    expect(initiate!.headers).toMatchObject({ authorization: `Key ${KEY}`, ...NO_FALLBACK });
    expect(JSON.parse(initiate!.headers['x-fal-object-lifecycle-preference']!)).toEqual({
      expiration_duration_seconds: defaults.mediaUploadLifetimeS,
      initial_acl: { default: 'forbid' },
    });
    expect(initiate!.body).toMatchObject({ content_type: 'image/png' });
    expect(initiate!.redirect).toBe('manual');
    // The PUT goes to the slot fal named, with the bytes and no key.
    expect(upload!).toMatchObject({ method: 'PUT', url: UPLOAD.uploadUrl, bytes: PIXEL });
    expect(upload!.headers).toMatchObject({ 'content-type': 'image/png', ...NO_FALLBACK });
    expect(upload!.headers).not.toHaveProperty('authorization');
    // The sign: keyed, for the file, for mediaUploadReuseS.
    expect(sign!.method).toBe('POST');
    const signUrl = new URL(sign!.url);
    expect(signUrl.origin + signUrl.pathname).toBe('https://api.fal.ai/v1/storage/files/sign');
    expect(signUrl.searchParams.get('url')).toBe(UPLOAD.fileUrl);
    expect(sign!.body).toEqual({ expiration_seconds: defaults.mediaUploadReuseS });
    expect(sign!.headers).toMatchObject({ authorization: `Key ${KEY}`, ...NO_FALLBACK });
    expect(submit!.body).toMatchObject({ image_urls: [UPLOAD.signedUrl] });
  });

  it('one upload serves calls on the same bytes, at once or later; each submit is signed its own link', async () => {
    const { double, adapter } = on();
    await Promise.all([adapter.submit(ACCESS, BYTES), adapter.submit(ACCESS, BYTES)]);
    await adapter.submit(ACCESS, BYTES);
    expect(double.of('initiate')).toHaveLength(1);
    expect(double.of('upload')).toHaveLength(1);
    expect(double.of('sign')).toHaveLength(3);
    expect(double.of('submit')).toHaveLength(3);
  });

  it('other bytes are another upload', async () => {
    const { double, adapter } = on();
    await adapter.submit(ACCESS, BYTES);
    const other = new Uint8Array([...PIXEL, 0]);
    await adapter.submit(ACCESS, request({ prompt: 'p', images: [other] }));
    expect(double.of('upload')).toHaveLength(2);
  });

  it('an upload is reused only while it has mediaUploadReuseS of its lifetime left', async () => {
    fakeClock();
    const { double, adapter } = on();
    await adapter.submit(ACCESS, BYTES);
    const reusable = (defaults.mediaUploadLifetimeS - defaults.mediaUploadReuseS) * 1000;
    vi.setSystemTime(reusable);
    await adapter.submit(ACCESS, BYTES);
    expect(double.of('upload')).toHaveLength(1);
    vi.setSystemTime(reusable + 1);
    await adapter.submit(ACCESS, BYTES);
    expect(double.of('upload')).toHaveLength(2);
  });

  it('a failed upload is not kept: the next call uploads again', async () => {
    const { double, adapter } = on({ initiate: [bare(503), ...HAPPY.initiate] });
    await expect(adapter.submit(ACCESS, BYTES)).rejects.toMatchObject({ sent: false });
    await adapter.submit(ACCESS, BYTES);
    expect(double.of('initiate')).toHaveLength(2);
  });

  it.each([
    ['initiate', 401, 'auth'],
    ['initiate', 403, 'auth'],
    ['initiate', 429, 'limit'],
    ['initiate', 503, 'transient'],
    ['upload', 403, 'auth'],
    ['upload', 500, 'transient'],
    ['sign', 403, 'auth'],
    ['sign', 429, 'limit'],
    ['sign', 502, 'transient'],
  ] as const)(
    'a %s answered %i fails %s, sent: false, and no submit is sent',
    async (kind, status, errorKind) => {
      const { double, adapter } = on({ [kind]: [bare(status)] });
      const error = await rejection(adapter.submit(ACCESS, BYTES));
      expect(error).toMatchObject({ kind: errorKind, sent: false });
      expect(double.of('submit')).toEqual([]);
    },
  );

  it.each(['initiate', 'upload', 'sign'] as const)(
    'a %s that fails at the connection is transient, sent: false',
    async (kind) => {
      const { double, adapter } = on({ [kind]: ['throw'] });
      await expect(adapter.submit(ACCESS, BYTES)).rejects.toMatchObject({
        kind: 'transient',
        sent: false,
      });
      expect(double.of('submit')).toEqual([]);
    },
  );

  it('an initiate or a sign reply that names no URL is unknown, sent: false', async () => {
    const empty: Frame = { status: 200, headers: {}, body: {} };
    for (const kind of ['initiate', 'sign'] as const) {
      const { double, adapter } = on({ [kind]: [empty] });
      await expect(adapter.submit(ACCESS, BYTES)).rejects.toMatchObject({ sent: false });
      expect(double.of('submit')).toEqual([]);
    }
  });

  it.each([
    ['initiate', defaults.mediaFailMs],
    ['sign', defaults.mediaFailMs],
    ['upload', defaults.mediaUploadMs],
  ] as const)(
    'a %s with no reply is given up at %i ms: transient, sent: false',
    async (kind, ms) => {
      fakeClock();
      const { double, adapter } = on({ [kind]: ['never'] });
      const submitted = rejection(adapter.submit(ACCESS, BYTES));
      await reached(double, kind);
      await vi.advanceTimersByTimeAsync(ms - 1);
      await vi.advanceTimersByTimeAsync(1);
      expect(await submitted).toMatchObject({ kind: 'transient', sent: false });
      expect(double.of('submit')).toEqual([]);
      // The request is held for its reply (src/held-fetch.ts), then reset: no timer is left.
      expect(vi.getTimerCount()).toBe(1);
      await vi.advanceTimersByTimeAsync(defaults.abortHoldMs);
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it('the caller’s signal ends an upload: aborted, sent: false', async () => {
    fakeClock();
    const { double, adapter } = on({ upload: ['never'] });
    const ender = new AbortController();
    const submitted = rejection(adapter.submit(ACCESS, { ...BYTES, signal: ender.signal }));
    await vi.advanceTimersByTimeAsync(10);
    ender.abort(new Error('caller left'));
    expect(await submitted).toMatchObject({ kind: 'aborted', sent: false });
    expect(double.of('submit')).toEqual([]);
  });

  it('a signal that ends after the uploads and before the submit sends no submit', async () => {
    const ender = new AbortController();
    const double = falDouble();
    const adapter = createFalMedia({
      fetch: async (input, init) => {
        const reply = await double.fetch(input, init);
        if (double.sent.at(-1)!.kind === 'sign') ender.abort(new Error('caller left'));
        return reply;
      },
    });
    const error = await rejection(adapter.submit(ACCESS, { ...BYTES, signal: ender.signal }));
    expect(error).toMatchObject({ kind: 'aborted', sent: false });
    expect(double.of('submit')).toEqual([]);
  });

  it('a submit sent is waited for whatever the signal does after it left', async () => {
    const ender = new AbortController();
    const double = falDouble();
    const adapter = createFalMedia({
      fetch: async (input, init) => {
        const kind =
          new URL(new Request(input, init).url).hostname === 'queue.fal.run' ? 'submit' : 'other';
        if (kind === 'submit') ender.abort(new Error('too late'));
        return double.fetch(input, init);
      },
    });
    await expect(adapter.submit(ACCESS, { ...LINKED, signal: ender.signal })).resolves.toEqual(JOB);
  });
});

describe('the uploads and links of several references', () => {
  const OTHER = new Uint8Array([...PIXEL, 0]);
  const initiated = (n: number): Frame => ({
    status: 200,
    headers: { 'content-type': 'application/json' },
    body: {
      file_url: `https://v3b.fal.media/files/b/test/upload-${String(n)}.png`,
      upload_url: `${UPLOAD.uploadUrl}-${String(n)}`,
    },
  });
  const signedFor = (n: number): Frame => ({
    status: 200,
    headers: { 'content-type': 'application/json' },
    body: { signed_url: `https://v3b.fal.media/files/b/test/upload-${String(n)}.png?signature=s` },
  });

  it('uploads every reference first, then signs them all, keeping the links in order', async () => {
    const { double, adapter } = on({
      initiate: [initiated(1), initiated(2)],
      sign: [signedFor(1), signedFor(2)],
    });
    await adapter.submit(ACCESS, request({ prompt: 'p', images: [PIXEL, new URL(LINK), OTHER] }));
    expect(double.sent.map((sent) => sent.kind)).toEqual([
      'initiate',
      'upload',
      'initiate',
      'upload',
      'sign',
      'sign',
      'submit',
    ]);
    expect(double.of('sign').map((sent) => new URL(sent.url).searchParams.get('url'))).toEqual([
      'https://v3b.fal.media/files/b/test/upload-1.png',
      'https://v3b.fal.media/files/b/test/upload-2.png',
    ]);
    expect(double.of('submit')[0]!.body).toMatchObject({
      image_urls: [
        'https://v3b.fal.media/files/b/test/upload-1.png?signature=s',
        LINK,
        'https://v3b.fal.media/files/b/test/upload-2.png?signature=s',
      ],
    });
  });

  it('a reused upload whose reuse ran out while later references uploaded is uploaded again before its sign', async () => {
    fakeClock();
    const reusable = (defaults.mediaUploadLifetimeS - defaults.mediaUploadReuseS) * 1000;
    const double = falDouble({ initiate: [initiated(1), initiated(2), initiated(3)] });
    const adapter = createFalMedia({
      fetch: (input, init) => {
        // The second reference's upload takes the first one's past its reuse.
        if (init?.method === 'PUT' && double.of('upload').length === 1)
          vi.setSystemTime(reusable + 1);
        return double.fetch(input, init);
      },
    });
    await adapter.submit(ACCESS, BYTES);
    vi.setSystemTime(reusable);
    await adapter.submit(ACCESS, request({ prompt: 'p', images: [PIXEL, OTHER] }));
    expect(double.of('upload')).toHaveLength(3);
    expect(
      double
        .of('sign')
        .slice(1)
        .map((sent) => new URL(sent.url).searchParams.get('url')),
    ).toEqual([
      'https://v3b.fal.media/files/b/test/upload-3.png',
      'https://v3b.fal.media/files/b/test/upload-2.png',
    ]);
  });

  it('a later upload that fails signs nothing and sends no submit: sent: false', async () => {
    const { double, adapter } = on({
      initiate: [initiated(1), bare(503)],
    });
    const error = await rejection(
      adapter.submit(ACCESS, request({ prompt: 'p', images: [PIXEL, OTHER] })),
    );
    expect(error).toMatchObject({ kind: 'transient', sent: false });
    expect(double.of('sign')).toEqual([]);
    expect(double.of('submit')).toEqual([]);
  });

  it('a sign that fails after every upload sends no submit: sent: false', async () => {
    const { double, adapter } = on({
      initiate: [initiated(1), initiated(2)],
      sign: [signedFor(1), bare(502)],
    });
    const error = await rejection(
      adapter.submit(ACCESS, request({ prompt: 'p', images: [PIXEL, OTHER] })),
    );
    expect(error).toMatchObject({ kind: 'transient', sent: false });
    expect(double.of('upload')).toHaveLength(2);
    expect(double.of('submit')).toEqual([]);
  });
});

describe('a picture of run() given as bytes', () => {
  it('link() uploads it privately by the same flow and signs one link, with no submit', async () => {
    const { double, adapter } = on();
    const link = await adapter.link!(ACCESS, { data: PIXEL, mediaType: 'image/png' });
    expect(link.href).toBe(UPLOAD.signedUrl);
    expect(double.sent.map((sent) => sent.kind)).toEqual(['initiate', 'upload', 'sign']);
    const [initiate, , sign] = double.sent;
    expect(initiate!.headers).toMatchObject({ authorization: `Key ${KEY}`, ...NO_FALLBACK });
    expect(JSON.parse(initiate!.headers['x-fal-object-lifecycle-preference']!)).toMatchObject({
      initial_acl: { default: 'forbid' },
    });
    expect(sign!.body).toEqual({ expiration_seconds: defaults.mediaUploadReuseS });
  });

  it('the same bytes are uploaded once and signed per call, as a submit’s references are', async () => {
    const { double, adapter } = on();
    await adapter.link!(ACCESS, { data: PIXEL, mediaType: 'image/png' });
    await adapter.link!(ACCESS, { data: PIXEL, mediaType: 'image/png' });
    expect(double.of('upload')).toHaveLength(1);
    expect(double.of('sign')).toHaveLength(2);
  });

  it('a failed sign rejects with its kind, sent: false', async () => {
    const { adapter } = on({ sign: [bare(502)] });
    const error = await rejection(adapter.link!(ACCESS, { data: PIXEL, mediaType: 'image/png' }));
    expect(error).toMatchObject({ kind: 'transient', sent: false });
  });
});

describe('the upload table', () => {
  const upload = (reuseUntil: number, aborted = false): Upload => {
    const ender = new AbortController();
    if (aborted) ender.abort();
    return { ender, waiting: 0, done: reuseUntil !== Infinity, reuseUntil };
  };

  it('prunes every upload past its reuse when one is added; one in flight or still reusable stays', () => {
    const table = new UploadTable();
    table.add('old-1', upload(100), 0);
    table.add('old-2', upload(150), 0);
    table.add('fresh', upload(10_000), 0);
    table.add('in-flight', upload(Infinity), 0);
    expect(table.size).toBe(4);
    table.add('new', upload(Infinity), 200);
    expect(table.size).toBe(3);
    expect(table.live('fresh', 200)).toBeDefined();
    expect(table.live('in-flight', 200)).toBeDefined();
    expect(table.live('new', 200)).toBeDefined();
  });

  it('never hands out an upload whose callers all ended', () => {
    const table = new UploadTable();
    table.add('ended', upload(Infinity, true), 0);
    expect(table.live('ended', 0)).toBeUndefined();
  });

  it('a call that comes as the last caller of an upload leaves it uploads again, and is not ended with it', async () => {
    const real = await crypto.subtle.digest('SHA-256', new Uint8Array(PIXEL));
    const double = falDouble({ upload: ['never', { status: 200, headers: {} }] });
    let release: () => void = () => undefined;
    const gate = new Promise<ArrayBuffer>((resolve) => (release = () => resolve(real)));
    const digest = crypto.subtle.digest.bind(crypto.subtle);
    let calls = 0;
    const spy = vi.spyOn(crypto.subtle, 'digest').mockImplementation((algorithm, data) => {
      calls += 1;
      return calls === 1 ? digest(algorithm, data) : gate;
    });
    try {
      const adapter = createFalMedia({ fetch: double.fetch });
      const ender = new AbortController();
      const first = rejection(adapter.submit(ACCESS, { ...BYTES, signal: ender.signal }));
      await reached(double, 'upload');
      const second = adapter.submit(ACCESS, BYTES);
      while (calls < 2) await new Promise((resolve) => setImmediate(resolve));
      ender.abort(new Error('caller left'));
      expect(await first).toMatchObject({ kind: 'aborted', sent: false });
      // The upload is given up as its last caller leaves (its request is held for a reply, src/held-fetch.ts):
      // the second call's lookup comes after that.
      await new Promise((resolve) => setImmediate(resolve));
      release();
      await expect(second).resolves.toEqual(JOB);
      expect(double.of('upload')).toHaveLength(2);
    } finally {
      spy.mockRestore();
    }
  });
});

describe('Retry-After on a 429 or 503', () => {
  const answered = (status: number, retryAfter: string, body?: unknown): Frame => ({
    status,
    headers: { 'retry-after': retryAfter },
    body,
  });

  it.each([
    ['submit', 429, '7', 7000],
    ['submit', 503, '0', 0],
    ['initiate', 429, '3', 3000],
    ['sign', 503, '12', 12_000],
  ] as const)('a %s answered %i with Retry-After %s carries retryAfterMs %i', async (...row) => {
    const [kind, status, header, ms] = row;
    const { adapter } = on({ [kind]: [answered(status, header, { detail: 'slow down' })] });
    const error = await rejection(adapter.submit(ACCESS, kind === 'submit' ? LINKED : BYTES));
    expect(error.retryAfterMs).toBe(ms);
  });

  it('an HTTP date is read as the time left until it, and a date passed as 0', async () => {
    fakeClock();
    vi.setSystemTime(Date.parse('2026-10-13T00:00:00Z'));
    const later = answered(429, 'Tue, 13 Oct 2026 00:00:30 GMT');
    const passed = answered(503, 'Mon, 12 Oct 2026 23:59:00 GMT');
    for (const [frame, ms] of [
      [later, 30_000],
      [passed, 0],
    ] as const) {
      const { adapter } = on({ submit: [frame] });
      expect((await rejection(adapter.submit(ACCESS, LINKED))).retryAfterMs).toBe(ms);
    }
  });

  it.each([
    ['status', 429, { detail: 'slow down' }],
    ['status', 503, undefined],
    ['result', 429, { detail: 'slow down' }],
    ['result', 503, undefined],
  ] as const)(
    'a %s read answered %i with Retry-After fails that poll with retryAfterMs',
    async (kind, status, body) => {
      const { adapter } = on({ [kind]: [answered(status, '5', body)] });
      const error = await rejection(adapter.poll(ACCESS, JOB));
      expect(error).toBeInstanceOf(PollFailure);
      expect(error).toMatchObject({ retryAfterMs: 5000, replied: true });
    },
  );

  it.each([
    ['a 500', answered(500, '5')],
    ['a 429 with no header', bare(429)],
    ['a header that is neither seconds nor a date', answered(429, 'soon')],
    ['negative seconds', answered(503, '-4')],
  ] as [string, Frame][])('%s carries no retryAfterMs', async (_, frame) => {
    const { adapter } = on({ submit: [frame] });
    const error = await rejection(adapter.submit(ACCESS, LINKED));
    expect(error.kind).toMatch(/^(limit|transient)$/);
    expect(error.retryAfterMs).toBeUndefined();
  });
});

describe('a refused or unsent submit', () => {
  it.each([
    ['no key', { apiKey: '' }, LINKED, 'auth'],
    ['a video request', ACCESS, { ...LINKED, kind: 'video' as const }, 'invalid'],
    [
      'an endpoint id that is a path out',
      ACCESS,
      { ...LINKED, endpoint: '../../v1/keys' },
      'invalid',
    ],
    ['a missing field', ACCESS, request({ prompt: 'p' }), 'invalid'],
    [
      'bytes that are no image',
      ACCESS,
      request({ prompt: 'p', images: [new Uint8Array([1, 2])] }),
      'invalid',
    ],
  ] as const)('%s is refused before any request: %s… sent: false', async (...row) => {
    const [, access, req, kind] = row;
    const { double, adapter } = on();
    await expect(adapter.submit(access, req)).rejects.toMatchObject({ kind, sent: false });
    expect(double.sent).toEqual([]);
  });

  it.each(['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED'])(
    'a submit whose connection failed with %s was never sent: transient, sent: false',
    async (code) => {
      for (const nested of [false, true]) {
        const double = falDouble();
        const adapter = createFalMedia({
          fetch: failing(double, 'submit', connectionFailure(code, nested)),
        });
        const error = await rejection(adapter.submit(ACCESS, LINKED));
        expect(error).toMatchObject({ kind: 'transient', sent: false });
        expect(error).not.toBeInstanceOf(SubmitUnanswered);
      }
    },
  );

  it.each([
    ['a reset', connectionFailure('ECONNRESET')],
    ['a failure with no cause', new TypeError('fetch failed')],
  ])(
    'a submit that failed with %s may have been sent: SubmitUnanswered, no sent',
    async (_, failure) => {
      const double = falDouble();
      const adapter = createFalMedia({ fetch: failing(double, 'submit', failure) });
      const error = await rejection(adapter.submit(ACCESS, LINKED));
      expect(error).toBeInstanceOf(SubmitUnanswered);
      expect(error.sent).toBeUndefined();
    },
  );

  it('a submit fal answered is never retried and carries no sent', async () => {
    const { double, adapter } = on({ submit: [bare(503)] });
    const error = await rejection(adapter.submit(ACCESS, LINKED));
    expect(error.kind).toBe('transient');
    expect(error.sent).toBeUndefined();
    expect(double.of('submit')).toHaveLength(1);
  });

  it('a submit with no reply is given up at mediaFailMs: SubmitUnanswered, one POST', async () => {
    fakeClock();
    const { double, adapter } = on({ submit: ['never'] });
    const submitted = rejection(adapter.submit(ACCESS, LINKED));
    await vi.advanceTimersByTimeAsync(defaults.mediaFailMs);
    expect(await submitted).toBeInstanceOf(SubmitUnanswered);
    expect(double.of('submit')).toHaveLength(1);
  });

  it('a submit reply whose response_url is not on fal’s queue is refused', async () => {
    const body = {
      ...(probe.submit.body as object),
      response_url: 'https://evil.example/requests/x',
    };
    const { adapter } = on({ submit: [{ ...probe.submit, body }] });
    await expect(adapter.submit(ACCESS, LINKED)).rejects.toMatchObject({ kind: 'unknown' });
  });
});

describe('the id payload', () => {
  it('round-trips the endpoint and the response URL at version 1, base64url, with no link or key', async () => {
    const { adapter } = on();
    const accepted = await adapter.submit(ACCESS, LINKED);
    const encoded = adapter.encodeId(accepted);
    expect(encoded.v).toBe('1');
    expect(encoded.payload).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(JSON.parse(Buffer.from(encoded.payload, 'base64url').toString())).toEqual({
      e: ENDPOINT,
      r: JOB_URLS.response,
    });
    expect(adapter.decodeId(encoded)).toEqual(JOB);
    expect(encoded.payload).not.toContain(KEY);
    expect(Buffer.from(encoded.payload, 'base64url').toString()).not.toContain('assets.example');
    expect(`image.fal.0.${encoded.v}.${encoded.payload}`.length).toBeLessThan(
      defaults.mediaJobIdChars,
    );
  });

  const payload = (value: unknown): string =>
    Buffer.from(JSON.stringify(value)).toString('base64url');

  it.each([
    ['another origin', payload({ e: ENDPOINT, r: 'https://evil.example/openai/requests/x' })],
    ['http', payload({ e: ENDPOINT, r: 'http://queue.fal.run/openai/requests/x' })],
    ['credentials', payload({ e: ENDPOINT, r: 'https://u:p@queue.fal.run/openai/requests/x' })],
    ['no request id', payload({ e: ENDPOINT, r: 'https://queue.fal.run/' })],
    ['a bad endpoint', payload({ e: '../x', r: JOB_URLS.response })],
    ['no JSON', Buffer.from('nope').toString('base64url')],
    ['no fields', payload({})],
  ])('refuses %s as invalid', (_, encoded) => {
    const { adapter } = on();
    expect(() => adapter.decodeId({ v: '1', payload: encoded })).toThrow(AgentError);
    try {
      adapter.decodeId({ v: '1', payload: encoded });
    } catch (error) {
      expect((error as AgentError).kind).toBe('invalid');
    }
  });

  it('refuses an unknown version', () => {
    const { adapter } = on();
    expect(() => adapter.decodeId({ v: '2', payload: adapter.encodeId(JOB).payload })).toThrow(
      /version/,
    );
  });
});

describe('the poll', () => {
  it('reads the status at the response URL’s /status, keyed, with the no-fallback header', async () => {
    const { double, adapter } = on({ status: [probe.statusInProgress] });
    await expect(adapter.poll(ACCESS, JOB)).resolves.toEqual({ status: 'in_progress' });
    expect(double.sent.map((sent) => sent.kind)).toEqual(['status']);
    expect(double.of('status')[0]!.url).toBe(JOB_URLS.status);
    expect(double.of('status')[0]!.headers).toMatchObject({
      authorization: `Key ${KEY}`,
      ...NO_FALLBACK,
    });
  });

  it.each([
    ['IN_QUEUE', probe.submit],
    ['IN_PROGRESS', jobReplies.frames.statusInProgress202],
  ])('a %s status is in progress', async (_, frame) => {
    const { adapter } = on({ status: [frame] });
    await expect(adapter.poll(ACCESS, JOB)).resolves.toEqual({ status: 'in_progress' });
  });

  it('COMPLETED reads the result: finished with each file’s URL, type and size, and the cost', async () => {
    const withSize = {
      ...resultAt(),
      body: {
        images: [
          {
            url: OUTPUT_URL,
            content_type: 'image/png',
            file_name: 'x.png',
            width: 1024,
            height: 1536,
          },
        ],
      },
    };
    const { double, adapter } = on({ result: [withSize] });
    const polled = await adapter.poll(ACCESS, JOB);
    expect(polled).toEqual({
      status: 'finished',
      files: [{ url: OUTPUT_URL, type: 'image/png', width: 1024, height: 1536 }],
      cost: { usd: 0.0053, source: 'estimated' },
    });
    expect(double.sent.map((sent) => sent.kind)).toEqual(['status', 'result', 'pricing']);
    expect(double.of('result')[0]!.url).toBe(JOB_URLS.response);
    for (const sent of double.sent) expect(sent.headers).toMatchObject(NO_FALLBACK);
    // The poll downloads nothing: the core fetches the files.
    expect(double.of('download')).toEqual([]);
  });

  it('a file fal names no size of has none', async () => {
    const { adapter } = on();
    const polled = await adapter.poll(ACCESS, JOB);
    expect(polled).toMatchObject({
      status: 'finished',
      files: [{ url: OUTPUT_URL, type: 'image/png' }],
    });
    if (polled.status === 'finished') expect(polled.files[0]).not.toHaveProperty('width');
  });

  it('a status 404 NOT_FOUND reads the result, whose 404 "Request not found" fails the job invalid', async () => {
    const id = jobReplies.inventedId;
    const { double, adapter } = on({
      status: [jobReplies.frames.statusNotFound404],
      result: [jobReplies.frames.resultNotFound404],
    });
    const polled = await adapter.poll(ACCESS, job(id));
    expect(polled).toMatchObject({
      status: 'failed',
      error: { kind: 'invalid' },
      cost: { source: 'unknown' },
    });
    expect(double.sent.map((sent) => sent.kind)).toEqual(['status', 'result']);
  });

  it('the result’s 400 carrying the job’s own request_id and queue URLs is in progress', async () => {
    const body = jobReplies.frames.inProgressResult400.body as { request_id: string };
    const { adapter } = on({
      status: [probe.statusCompleted],
      result: [jobReplies.frames.inProgressResult400],
    });
    await expect(adapter.poll(ACCESS, job(body.request_id))).resolves.toEqual({
      status: 'in_progress',
    });
  });

  it('the in-progress 400 for another request id is fal’s error body: failed invalid', async () => {
    const { adapter } = on({
      status: [probe.statusCompleted],
      result: [jobReplies.frames.inProgressResult400],
    });
    await expect(adapter.poll(ACCESS, job('another-request'))).resolves.toMatchObject({
      status: 'failed',
      error: { kind: 'invalid' },
    });
  });

  it('a 499 client_cancelled is failed, aborted (the frame is built from fal’s documentation; seen live once with that body)', async () => {
    expect(docs.clientCancelled499).toMatchObject({
      status: 499,
      body: { error_type: 'client_cancelled' },
    });
    const { adapter } = on({ status: [probe.statusCompleted], result: [docs.clientCancelled499] });
    await expect(adapter.poll(ACCESS, JOB)).resolves.toMatchObject({
      status: 'failed',
      error: { kind: 'aborted' },
      cost: { source: 'unknown' },
    });
  });

  it.each([
    ['a 422 the job failed with', probe.failedMissing, 'invalid', { usd: 0, source: 'estimated' }],
    [
      'a link fal could not read',
      probe.failedFileDownload,
      'invalid',
      { usd: 0, source: 'estimated' },
    ],
    ['a content refusal', docs.contentPolicy422, 'refusal', { source: 'unknown' }],
    [
      'a 5xx with fal’s error body',
      docs.internalServerError500,
      'transient',
      { source: 'unknown' },
    ],
    ['a 504 generation timeout', docs.generationTimeout504, 'transient', { source: 'unknown' }],
  ])('%s at the result is final: failed %s', async (...row) => {
    const [, frame, kind, cost] = row;
    const { adapter } = on({ result: [frame] });
    await expect(adapter.poll(ACCESS, JOB)).resolves.toEqual({
      status: 'failed',
      error: expect.objectContaining({ kind }) as unknown,
      cost,
    });
  });

  // A status read never carries the job's outcome; fal's error body there sends
  // the result read, as a NOT_FOUND status does, and the result's answer is the outcome.
  const inProgressId = (jobReplies.frames.inProgressResult400.body as { request_id: string })
    .request_id;
  const falBody503: Frame = {
    status: 503,
    headers: { 'content-type': 'application/json' },
    body: { detail: 'Service temporarily unavailable' },
  };
  it.each([
    ['a 422', probe.failedMissing],
    ['a 500', docs.internalServerError500],
    ['a 503', falBody503],
    ['a 404 "Request not found"', jobReplies.frames.resultNotFound404],
  ] as [string, Frame][])(
    '%s with fal’s error body at the status read sends the result read: still running, it stays in progress',
    async (...row) => {
      const [, frame] = row;
      const { double, adapter } = on({
        status: [frame],
        result: [jobReplies.frames.inProgressResult400],
      });
      await expect(adapter.poll(ACCESS, job(inProgressId))).resolves.toEqual({
        status: 'in_progress',
      });
      expect(double.sent.map((sent) => sent.kind)).toEqual(['status', 'result']);
    },
  );

  it.each([
    ['a 422', probe.failedMissing],
    ['a 500', docs.internalServerError500],
    ['a 503', falBody503],
  ] as [string, Frame][])(
    '%s with fal’s error body at the status read sends the result read, whose error body is final',
    async (...row) => {
      const [, frame] = row;
      const { double, adapter } = on({ status: [frame], result: [docs.contentPolicy422] });
      await expect(adapter.poll(ACCESS, JOB)).resolves.toMatchObject({
        status: 'failed',
        error: { kind: 'refusal' },
      });
      expect(double.sent.map((sent) => sent.kind)).toEqual(['status', 'result']);
    },
  );

  it('a 5xx with fal’s error body at the status read, then a finished result, is finished and billed', async () => {
    const { adapter } = on({ status: [docs.internalServerError500] });
    await expect(adapter.poll(ACCESS, JOB)).resolves.toMatchObject({
      status: 'finished',
      cost: { usd: 0.0053, source: 'estimated' },
    });
  });

  it.each([
    ['a bare 500', bare(500)],
    ['a 502 a proxy wrote', { status: 502, headers: {}, body: { error: 'Bad gateway' } }],
    ['a 422 with an empty detail', { status: 422, headers: {}, body: { detail: '' } }],
  ] as [string, Frame][])(
    '%s at the status read is not final: the poll fails, replied',
    async (...row) => {
      const [, frame] = row;
      const { adapter } = on({ status: [frame] });
      const error = await rejection(adapter.poll(ACCESS, JOB));
      expect(error).toBeInstanceOf(PollFailure);
      expect((error as PollFailure).replied).toBe(true);
    },
  );

  it('a 5xx billing units still has an unknown cost', async () => {
    const frame = { ...docs.internalServerError500, headers: { 'x-fal-billable-units': '1' } };
    const { adapter } = on({ result: [frame] });
    await expect(adapter.poll(ACCESS, JOB)).resolves.toMatchObject({ cost: { source: 'unknown' } });
  });

  it.each([
    ['status', 401, 'auth'],
    ['status', 403, 'auth'],
    ['status', 429, 'limit'],
    ['result', 401, 'auth'],
    ['result', 429, 'limit'],
  ] as const)(
    'a %s read answered %i with fal’s error body fails that poll: %s, replied',
    async (kind, status, errorKind) => {
      const frame: Frame = { status, headers: {}, body: { detail: 'no' } };
      const { adapter } = on({ [kind]: [frame] });
      const error = await rejection(adapter.poll(ACCESS, JOB));
      expect(error).toBeInstanceOf(PollFailure);
      expect(error).toMatchObject({ kind: errorKind, replied: true });
    },
  );

  it.each([
    ['a bare 503 status', { status: [bare(503)] }],
    ['a bare 502 result', { result: [bare(502)] }],
    [
      'a 2xx status naming no status',
      { status: [{ status: 200, headers: {}, body: { status: 'ODD' } }] },
    ],
    ['a result naming no images', { result: [{ status: 200, headers: {}, body: { images: [] } }] }],
  ] as [string, Script][])('%s fails that poll with a reply', async (_, script) => {
    const { adapter } = on(script);
    const error = await rejection(adapter.poll(ACCESS, JOB));
    expect(error).toBeInstanceOf(PollFailure);
    expect((error as PollFailure).replied).toBe(true);
  });

  it('a read that fails at the connection fails that poll with no reply', async () => {
    const { adapter } = on({ status: ['throw'] });
    const error = await rejection(adapter.poll(ACCESS, JOB));
    expect(error).toMatchObject({ kind: 'transient', replied: false });
  });

  it('a read with no reply is given up at mediaFailMs, with no reply', async () => {
    fakeClock();
    const { adapter } = on({ status: ['never'] });
    const polled = rejection(adapter.poll(ACCESS, JOB));
    await vi.advanceTimersByTimeAsync(defaults.mediaFailMs);
    expect(await polled).toMatchObject({ kind: 'transient', replied: false });
    // The request is held for its reply (src/held-fetch.ts), then reset: no timer is left.
    expect(vi.getTimerCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(defaults.abortHoldMs);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('a read the signal ends rejects aborted', async () => {
    const { adapter } = on({ status: ['never'] });
    const ender = new AbortController();
    const polled = rejection(adapter.poll(ACCESS, JOB, { signal: ender.signal }));
    ender.abort(new AgentError('aborted', 'enough'));
    expect(await polled).toMatchObject({ kind: 'aborted' });
  });

  it('refuses a job whose response URL is not on the queue, sending the key nowhere', async () => {
    const { double, adapter } = on();
    const foreign = { ...JOB, responseUrl: 'https://evil.example/requests/x' };
    await expect(adapter.poll(ACCESS, foreign)).rejects.toMatchObject({ kind: 'invalid' });
    expect(double.sent).toEqual([]);
  });
});

describe('fetchFile', () => {
  const FILE = { url: OUTPUT_URL, type: 'image/png' };

  it('downloads the file with no key and the no-fallback header', async () => {
    const { double, adapter } = on();
    await expect(adapter.fetchFile(ACCESS, JOB, { file: FILE })).resolves.toEqual(PIXEL);
    expect(double.of('download')[0]!.url).toBe(OUTPUT_URL);
    expect(double.of('download')[0]!.headers).not.toHaveProperty('authorization');
    expect(double.of('download')[0]!.headers).toMatchObject(NO_FALLBACK);
  });

  it.each([404, 410])('a %i is invalid: the provider no longer holds this file', async (status) => {
    const { adapter } = on({ download: [bare(status)] });
    await expect(adapter.fetchFile(ACCESS, JOB, { file: FILE })).rejects.toMatchObject({
      kind: 'invalid',
      message: 'the provider no longer holds this file',
    });
  });

  it.each([500, 403])('a %i is transient', async (status) => {
    const { adapter } = on({ download: [bare(status)] });
    await expect(adapter.fetchFile(ACCESS, JOB, { file: FILE })).rejects.toMatchObject({
      kind: 'transient',
    });
  });

  it('a download that stalls after its first bytes ends transient mediaFailMs after the last byte', async () => {
    fakeClock();
    const { adapter } = on({
      download: [{ status: 200, broken: 'never ends', first: PIXEL.subarray(0, 4) }],
    });
    let settled = false;
    const fetched = rejection(adapter.fetchFile(ACCESS, JOB, { file: FILE })).finally(
      () => (settled = true),
    );
    await vi.advanceTimersByTimeAsync(defaults.mediaFailMs - 1);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await fetched).toMatchObject({ kind: 'transient' });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('a slow download that keeps sending bytes is not cut by mediaFailMs', async () => {
    fakeClock();
    const chunks = 4;
    const gap = defaults.mediaFailMs - 1000;
    const adapter = createFalMedia({
      fetch: () =>
        Promise.resolve(
          new Response(
            new ReadableStream<Uint8Array>({
              async start(controller) {
                for (let at = 0; at < chunks; at++) {
                  await new Promise((resolve) => setTimeout(resolve, gap));
                  controller.enqueue(new Uint8Array([at]));
                }
                controller.close();
              },
            }),
          ),
        ),
    });
    const fetched = adapter.fetchFile(ACCESS, JOB, { file: FILE });
    await vi.advanceTimersByTimeAsync(gap * chunks);
    await expect(fetched).resolves.toEqual(new Uint8Array([0, 1, 2, 3]));
  });

  it('a download with no reply ends transient at mediaFailMs', async () => {
    fakeClock();
    const { adapter } = on({ download: ['never'] });
    const fetched = rejection(adapter.fetchFile(ACCESS, JOB, { file: FILE }));
    await vi.advanceTimersByTimeAsync(defaults.mediaFailMs);
    expect(await fetched).toMatchObject({ kind: 'transient' });
  });

  it('the signal ends a download: aborted', async () => {
    const { adapter } = on({ download: ['never'] });
    const ender = new AbortController();
    const fetched = rejection(adapter.fetchFile(ACCESS, JOB, { file: FILE, signal: ender.signal }));
    ender.abort(new Error('enough'));
    expect(await fetched).toMatchObject({ kind: 'aborted' });
  });

  it('refuses a file URL that is not https', async () => {
    const { double, adapter } = on();
    await expect(
      adapter.fetchFile(ACCESS, JOB, {
        file: { url: 'http://v3.fal.media/x.png', type: 'image/png' },
      }),
    ).rejects.toMatchObject({ kind: 'invalid' });
    expect(double.sent).toEqual([]);
  });
});

describe('the cancel', () => {
  it.each([
    ['202 CANCELLATION_REQUESTED', jobReplies.frames.cancelRequested202],
    ['400 ALREADY_COMPLETED', probe.cancelCompleted],
    ['a bare 404', bare(404)],
  ])('is one keyed PUT at /cancel that resolves on %s', async (_, frame) => {
    const { double, adapter } = on({ cancel: [frame] });
    await adapter.cancel(ACCESS, JOB);
    expect(double.sent.map((sent) => sent.kind)).toEqual(['cancel']);
    expect(double.of('cancel')[0]).toMatchObject({ method: 'PUT', url: JOB_URLS.cancel });
    expect(double.of('cancel')[0]!.headers).toMatchObject({
      authorization: `Key ${KEY}`,
      ...NO_FALLBACK,
    });
  });

  it('with no reply rejects transient', async () => {
    const { adapter } = on({ cancel: ['throw'] });
    await expect(adapter.cancel(ACCESS, JOB)).rejects.toMatchObject({ kind: 'transient' });
  });
});

describe('the adapter’s declared kinds and input', () => {
  it('serves image only', () => {
    expect(createFalMedia().kinds).toEqual(['image']);
  });

  it('MediaInput has no mask', () => {
    expectTypeOf<MediaInput>().not.toHaveProperty('mask');
    expectTypeOf<MediaInput['images']>().toEqualTypeOf<readonly (Uint8Array | URL)[] | undefined>();
  });
});
