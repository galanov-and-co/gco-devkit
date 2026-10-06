// fal's queue calls over the package's own `fetch` (src/providers/fal/media.ts), on a double answering with the
// live probe's captured replies and, where none was captured, fal's documented ones: one submit, never retried; the
// status, the result and the cancel at the URLs the submit returned; the job's outcome judged at the result read, or
// at a status read carrying fal's error body; and the 60 s a job's reads may go without a reply, on fake timers.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { MediaJob, MediaProvider } from '../../src/contracts.js';
import { defaults } from '../../src/declarations/defaults.js';
import { AgentError } from '../../src/errors.js';
import { collectJob } from '../../src/media.js';
import { createFalMedia } from '../../src/providers/fal/media.js';
import {
  ENDPOINT,
  JOB,
  OUTPUT_URL,
  PIXEL,
  bare,
  docs,
  falDouble,
  probe,
  resultAt,
  times,
  type FalDouble,
  type Reply,
  type Script,
} from '../fake/fal-queue.js';

const ACCESS = { apiKey: 'the-passed-key' };
const KEYED = { accept: 'application/json', authorization: 'Key the-passed-key' };
const REQUEST = {
  endpoint: ENDPOINT,
  effort: 'low',
  input: { prompt: 'Redraw it.', images: [PIXEL], size: 'square' },
} as const;

const DECOYS = ['FAL_KEY', 'OPENROUTER_API_KEY', 'OPENAI_API_KEY', 'OPENAI_ORG_ID'] as const;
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

const on = (script: Script = {}): { double: FalDouble; provider: MediaProvider } => {
  const double = falDouble(script);
  return { double, provider: createFalMedia({ fetch: double.fetch }) };
};

const kindOf = async (promise: Promise<unknown>): Promise<string> => {
  const error: unknown = await promise.then(
    () => undefined,
    (thrown: unknown) => thrown,
  );
  if (!(error instanceof AgentError)) throw new Error(`not an AgentError: ${String(error)}`);
  return error.kind;
};

describe('the submit', () => {
  it('is one POST to the endpoint, answered with the job’s id and the three URLs fal returned', async () => {
    const { double, provider } = on();
    const job = await provider.submit(ACCESS, REQUEST);
    expect(job).toEqual(JOB);
    expect(double.sent.map((request) => `${request.method} ${request.url}`)).toEqual([
      `POST https://queue.fal.run/${ENDPOINT}`,
    ]);
  });

  it('answered 503 gives exactly one POST: it is never retried', async () => {
    const { double, provider } = on({ submit: [bare(503)] });
    expect(await kindOf(provider.submit(ACCESS, REQUEST))).toBe('transient');
    expect(double.sent.map((request) => request.method)).toEqual(['POST']);
  });

  it('that fails at the connection gives exactly one POST and ends transient', async () => {
    const { double, provider } = on({ submit: ['throw'] });
    expect(await kindOf(provider.submit(ACCESS, REQUEST))).toBe('transient');
    expect(double.sent).toHaveLength(1);
  });

  it('refuses a reply whose URLs are not on fal’s queue, and sends the key to none of them', async () => {
    const body = {
      ...(probe.submit.body as object),
      status_url: 'https://queue.fal.run.example/x',
    };
    const { double, provider } = on({ submit: [{ ...probe.submit, body }] });
    expect(await kindOf(provider.submit(ACCESS, REQUEST))).toBe('unknown');
    expect(double.sent).toHaveLength(1);
  });

  it('refuses a reply that names no job', async () => {
    const { provider } = on({ submit: [{ ...probe.submit, body: { status: 'IN_QUEUE' } }] });
    expect(await kindOf(provider.submit(ACCESS, REQUEST))).toBe('unknown');
  });

  it.each(['../../v1/keys', 'openai/../x', 'openai/gpt?x=1', 'https://example.com/x', ''])(
    'refuses the endpoint %j before any request',
    async (endpoint) => {
      const { double, provider } = on();
      expect(await kindOf(provider.submit(ACCESS, { ...REQUEST, endpoint }))).toBe('invalid');
      expect(double.sent).toEqual([]);
    },
  );
});

describe('the key and the headers', () => {
  it('every request carries the key passed as `access`, by value, with the host’s FAL_KEY a decoy', async () => {
    const { double, provider } = on();
    const job = await provider.submit(ACCESS, REQUEST);
    await provider.status(ACCESS, job);
    await provider.result(ACCESS, job);
    await provider.cancel(ACCESS, job);
    expect(double.sent.map((request) => [request.kind, request.headers])).toEqual([
      ['submit', { ...KEYED, 'content-type': 'application/json' }],
      ['status', KEYED],
      ['result', KEYED],
      // An output is public on fal's CDN: its download carries no header of ours.
      ['download', {}],
      ['pricing', KEYED],
      ['cancel', KEYED],
    ]);
    expect(JSON.stringify(double.sent)).not.toContain('decoy');
  });

  it('a keyed request follows no redirect, so the key goes only where it was sent', async () => {
    const { double, provider } = on();
    const job = await provider.submit(ACCESS, REQUEST);
    await provider.status(ACCESS, job);
    await provider.result(ACCESS, job);
    await provider.cancel(ACCESS, job);
    expect(double.sent.map((request) => [request.kind, request.redirect])).toEqual([
      ['submit', 'manual'],
      ['status', 'manual'],
      ['result', 'manual'],
      ['download', 'follow'],
      ['pricing', 'manual'],
      ['cancel', 'manual'],
    ]);
  });

  it.each([undefined, {}, { apiKey: '' }])(
    'a call with the access %j sends no request',
    async (access) => {
      const { double, provider } = on();
      const none = access as never;
      expect(await kindOf(provider.submit(none, REQUEST))).toBe('auth');
      expect(await kindOf(provider.status(none, JOB))).toBe('auth');
      expect(await kindOf(provider.result(none, JOB))).toBe('auth');
      expect(await kindOf(provider.cancel(none, JOB))).toBe('auth');
      expect(double.sent).toEqual([]);
    },
  );

  it.each(['statusUrl', 'responseUrl', 'cancelUrl'] as const)(
    'a job whose %s is not on fal’s queue gets no request, so a log cannot send the key elsewhere',
    async (field) => {
      const { double, provider } = on();
      for (const url of [
        'https://example.com/requests/1/status',
        'http://queue.fal.run/x',
        'https://queue.fal.run.example/x',
        'https://user@queue.fal.run:8443/x',
        'not a url',
      ]) {
        const job: MediaJob = { ...JOB, [field]: url };
        const call =
          field === 'statusUrl'
            ? provider.status(ACCESS, job)
            : field === 'responseUrl'
              ? provider.result(ACCESS, job)
              : provider.cancel(ACCESS, job);
        expect(await kindOf(call), url).toBe('invalid');
      }
      expect(double.sent).toEqual([]);
    },
  );
});

describe('the status and the result', () => {
  it('go to the URLs the submit returned', async () => {
    const { double, provider } = on({ status: [probe.statusInProgress, probe.statusCompleted] });
    const job = await provider.submit(ACCESS, REQUEST);
    expect(await provider.status(ACCESS, job)).toBe('pending');
    expect(await provider.status(ACCESS, job)).toBe('completed');
    const result = await provider.result(ACCESS, job);
    expect(double.of('status').map((request) => request.url)).toEqual([
      job.statusUrl,
      job.statusUrl,
    ]);
    expect(double.of('result').map((request) => request.url)).toEqual([job.responseUrl]);
    expect(double.of('download').map((request) => request.url)).toEqual([OUTPUT_URL]);
    if (!result.read) throw new Error('the result was not read');
    expect(result.files).toEqual([
      { name: 'TQBxnrQD8QP0I0ynGgNuH_DjllMWiZ.png', url: OUTPUT_URL, data: PIXEL },
    ]);
  });

  it('the captured queued status reads pending', async () => {
    // The submit's own reply is the one captured `IN_QUEUE` body.
    const { provider } = on({ status: [probe.submit] });
    expect(await provider.status(ACCESS, JOB)).toBe('pending');
  });

  it('a 2xx status that names no status fal documents ends unknown', async () => {
    const { provider } = on({ status: [{ ...probe.statusCompleted, body: { status: 'NEW' } }] });
    expect(await kindOf(provider.status(ACCESS, JOB))).toBe('unknown');
  });

  it.each([
    ['a bare 503', bare(503)],
    ['a bare 500', bare(500)],
    ['a bare 504', bare(504)],
    ['a bare 404', bare(404)],
    ['a bare 401', bare(401)],
    ['a redirect', { status: 302, headers: { location: 'https://example.com/' } }],
    ['a body that is not JSON', { status: 502, headers: {}, body: 'Bad Gateway' }],
    ['a JSON body without `detail`', { status: 500, headers: {}, body: { message: 'no' } }],
    ['a thrown fetch', 'throw'],
  ] as [string, Reply][])(
    '%s is a read without a reply, at the status and at the result',
    async (_, reply) => {
      const { provider } = on({ status: [reply], result: [reply] });
      expect(await provider.status(ACCESS, JOB)).toBe('unreadable');
      expect(await provider.result(ACCESS, JOB)).toEqual({ read: false });
    },
  );

  it('an output that cannot be downloaded leaves the result unread', async () => {
    for (const download of [{ status: 503, bytes: new Uint8Array() }, 'throw'] as Reply[]) {
      const { provider } = on({ download: [download] });
      expect(await provider.result(ACCESS, JOB)).toEqual({ read: false });
    }
  });

  it('an output named at a URL that is not https ends unknown, with no download', async () => {
    const { double, provider } = on({ result: [resultAt('http://v3.fal.media/x.png')] });
    expect(await kindOf(provider.result(ACCESS, JOB))).toBe('unknown');
    expect(double.of('download')).toEqual([]);
  });

  it('an aborted read rejects with the abort, never as a read without a reply', async () => {
    const { provider } = on();
    const aborted = AbortSignal.abort();
    await expect(provider.status(ACCESS, JOB, aborted)).rejects.toMatchObject({
      name: 'AbortError',
    });
    await expect(provider.result(ACCESS, JOB, aborted)).rejects.toMatchObject({
      name: 'AbortError',
    });
  });
});

describe('the cancel', () => {
  it.each([
    ['202 CANCELLATION_REQUESTED', probe.cancelRequested],
    ['400 ALREADY_COMPLETED', probe.cancelCompleted],
    ['a bare 503', bare(503)],
    ['a bare 404', bare(404)],
    ['a network failure', 'throw'],
  ] as [string, Reply][])('is one PUT to the returned URL and resolves on %s', async (_, reply) => {
    const { double, provider } = on({ cancel: [reply] });
    await expect(provider.cancel(ACCESS, JOB)).resolves.toBeUndefined();
    expect(double.sent.map((request) => `${request.method} ${request.url}`)).toEqual([
      `PUT ${JOB.cancelUrl}`,
    ]);
  });
});

/** Collects the job on fake timers from t=0, and answers how it ended. */
async function collected(
  double: FalDouble,
): Promise<{ done: boolean; kind?: string; message?: string }> {
  vi.useFakeTimers();
  vi.setSystemTime(0);
  const provider = createFalMedia({ fetch: double.fetch });
  let ended: { done: boolean; kind?: string; message?: string } | undefined;
  void collectJob(provider, JOB, {
    access: ACCESS,
    pollMs: defaults.mediaPollMs,
    failMs: defaults.mediaFailMs,
  }).then(
    () => (ended = { done: true }),
    (error: unknown) =>
      (ended = {
        done: false,
        kind: (error as AgentError).kind,
        message: (error as Error).message,
      }),
  );
  for (let step = 0; step < 400 && ended === undefined; step++)
    await vi.advanceTimersByTimeAsync(defaults.mediaPollMs);
  if (ended === undefined) throw new Error('the job did not end in 400 s');
  // Nothing is read once the job has ended.
  const reads = double.sent.length;
  await vi.advanceTimersByTimeAsync(120_000);
  expect(double.sent.length).toBe(reads);
  expect(vi.getTimerCount()).toBe(0);
  return ended;
}

const seconds = (double: FalDouble, kind: 'status' | 'result'): number[] =>
  double.of(kind).map((request) => request.at / 1000);
const upTo = (last: number): number[] => Array.from({ length: last + 1 }, (_, at) => at);

describe('a job’s outcome', () => {
  it('the package’s numbers are a 1 s poll and a 60 s window', () => {
    expect([defaults.mediaPollMs, defaults.mediaFailMs]).toEqual([1000, 60_000]);
  });

  it('a plain COMPLETED status followed by a 422 at the result ends the job in error from that read', async () => {
    const double = falDouble({ result: [probe.failedMissing] });
    expect(await collected(double)).toMatchObject({ done: false, kind: 'invalid' });
    expect(double.of('status')).toHaveLength(1);
    expect(double.of('result')).toHaveLength(1);
  });

  it('a COMPLETED status carrying `error` and `error_type` followed by the 200 result ends done', async () => {
    const double = falDouble({ status: [docs.statusCompletedWithError] });
    expect(await collected(double)).toEqual({ done: true });
    expect(double.of('result')).toHaveLength(1);
  });

  it('a status read answered with fal’s error body ends the job there', async () => {
    const double = falDouble({ status: [docs.requestError404] });
    expect(await collected(double)).toMatchObject({ done: false, kind: 'invalid' });
    expect(double.of('status')).toHaveLength(1);
    expect(double.of('result')).toEqual([]);
  });

  it('bare 503 status reads at t=0…59, then COMPLETED at t=60, end done', async () => {
    const double = falDouble({ status: [...times(60, bare(503)), probe.statusCompleted] });
    expect(await collected(double)).toEqual({ done: true });
    expect(seconds(double, 'status')).toEqual(upTo(60));
  });

  it.each([
    ['bare 503 status reads', bare(503)],
    ['a thrown fetch at every status read', 'throw'],
  ] as [string, Reply][])(
    '%s at t=0…60 end the job at the read at t=60, 61 reads in all',
    async (_, reply) => {
      const double = falDouble({ status: [reply] });
      const ended = await collected(double);
      expect(ended).toMatchObject({ done: false, kind: 'transient' });
      expect(ended.message).toMatch(/without a reply for 60 s/);
      expect(seconds(double, 'status')).toEqual(upTo(60));
      expect(double.of('result')).toEqual([]);
    },
  );

  it.each([
    ['a bare 503', bare(503)],
    ['a thrown fetch', 'throw'],
  ] as [string, Reply][])(
    'after COMPLETED, the result answering %s for 10 s, then 200, ends done',
    async (_, reply) => {
      const double = falDouble({ result: [...times(10, reply), resultAt()] });
      expect(await collected(double)).toEqual({ done: true });
      expect(double.of('status')).toHaveLength(1);
      expect(seconds(double, 'result')).toEqual(upTo(10));
    },
  );

  it('the result answering bare 503s for 60 s ends the job transient at the read at t=60', async () => {
    const double = falDouble({ result: [bare(503)] });
    expect(await collected(double)).toMatchObject({ done: false, kind: 'transient' });
    expect(seconds(double, 'result')).toEqual(upTo(60));
  });

  it('a 2xx read restarts the 60 s: 50 s of bare 503s, IN_PROGRESS, 50 s more, then COMPLETED, end done', async () => {
    const double = falDouble({
      status: [
        ...times(50, bare(503)),
        probe.statusInProgress,
        ...times(50, bare(503)),
        probe.statusCompleted,
      ],
    });
    expect(await collected(double)).toEqual({ done: true });
    expect(seconds(double, 'status')).toEqual(upTo(101));
  });

  it('the count runs across the status and the result: 30 s of each without a reply end the job', async () => {
    // A status that never reads, then COMPLETED, restarts the count; from there the result alone must fill 60 s.
    const double = falDouble({
      status: [...times(30, bare(503)), probe.statusCompleted],
      result: [bare(503)],
    });
    expect(await collected(double)).toMatchObject({ done: false, kind: 'transient' });
    expect(double.of('result')).toHaveLength(61);
  });

  it('the documented 504 generation_timeout at the result gives one result read and no more', async () => {
    const double = falDouble({ result: [docs.generationTimeout504] });
    expect(await collected(double)).toMatchObject({ done: false, kind: 'transient' });
    expect(double.of('result')).toHaveLength(1);
  });

  it('a stop while it waits ends the collect with the abort, and leaves no timer', async () => {
    vi.useFakeTimers();
    const double = falDouble({ status: [probe.statusInProgress] });
    const stop = new AbortController();
    const ended = collectJob(createFalMedia({ fetch: double.fetch }), JOB, {
      access: ACCESS,
      pollMs: 1000,
      failMs: 60_000,
      signal: stop.signal,
    }).catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(2500);
    stop.abort();
    expect(await ended).toMatchObject({ name: 'AbortError' });
    expect(vi.getTimerCount()).toBe(0);
    expect(double.of('status')).toHaveLength(3);
  });
});
