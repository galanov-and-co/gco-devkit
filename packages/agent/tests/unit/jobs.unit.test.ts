// The job core called from code: the id, `get(id)`, `status()`, `wait()`, `cancel()`, the final and
// age rules, the poll schedule and the submit before acceptance, each on both kinds through the test-only fake media
// provider (src/testing/media.ts). `agent.image()` is the image kind's door; video's is not built, so the core's own
// `mediaJobs` drives video here.
import { afterEach, describe, expect, it, vi } from 'vitest';

import { agentSetup, createAgentFrom, type AgentConfig } from '../../src/agent.js';
import type { MediaKind, RoutingTable } from '../../src/contracts.js';
import { RETRY_AFTER_MAX_MS, defaults } from '../../src/declarations/defaults.js';
import { AgentError, PollFailure, SubmitUnanswered } from '../../src/errors.js';
import { PollSchedule, mediaJobs } from '../../src/jobs.js';
import { createFalMedia } from '../../src/providers/fal/media.js';
import { fakeDeclaration } from '../../src/testing/harness.js';
import {
  createFakeMedia,
  fakeMediaProvider,
  finished,
  inProgress,
  type FakeMedia,
  type FakeMediaScript,
} from '../../src/testing/media.js';
import { hostInternals } from '../fake/agent.js';
import { JOB, falDouble } from '../fake/fal-queue.js';
import { testProvider } from '../fake/provider.js';
import { fakeRegistry, fakeTable } from '../fake/registry.js';

const KEY = 'key-of-the-agent';
const keyed = fakeDeclaration({ id: 'fake-k', auth: ['apiKey'], textProtocols: ['openai-chat'] });
const second = fakeDeclaration({ id: 'fake-m', auth: ['apiKey'], textProtocols: ['openai-chat'] });
const plain = fakeDeclaration({ id: 'fake-a' });

const TABLE: RoutingTable = {
  review: fakeTable['review']!,
  'image-high': {
    kind: 'media',
    cells: [
      { harness: 'fake-k', model: 'fake-image', effort: 'high', priority: 0 },
      { harness: 'fake-m', model: 'fake-image-2', effort: 'low', priority: 1 },
    ],
  },
  'video-high': {
    kind: 'media',
    cells: [
      { harness: 'fake-k', model: 'fake-video', effort: 'high', priority: 0 },
      { harness: 'fake-m', model: 'fake-video-2', effort: 'low', priority: 1 },
    ],
  },
};
const CATEGORY: Record<MediaKind, string> = { image: 'image-high', video: 'video-high' };
const OTHER: Record<MediaKind, MediaKind> = { image: 'video', video: 'image' };
const INPUT = { prompt: 'Draw a fox.' };
const KINDS: MediaKind[] = ['image', 'video'];

afterEach(() => {
  vi.useRealTimers();
});

/** Fake timers and a clock at `at`, with `setImmediate` left real. */
function fakeClock(at = 1_800_000_000_000): void {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  vi.setSystemTime(at);
}

interface Made {
  readonly media: FakeMedia;
  readonly jobs: ReturnType<typeof mediaJobs>;
}

function made(
  script: FakeMediaScript = {},
  options: { harnesses?: readonly string[]; media?: 'none' } = {},
): Made {
  const media = createFakeMedia(script);
  const registry = fakeRegistry({
    harnesses: [keyed, second, plain],
    providers: [testProvider, fakeMediaProvider],
    ...(options.media === 'none' ? {} : { media: { 'fake-media': () => media.adapter } }),
    table: TABLE,
  });
  const auth = { provider: 'fake-media', apiKey: KEY };
  const config = {
    harnesses: Object.fromEntries(
      (options.harnesses ?? ['fake-k', 'fake-m']).map((id) => [
        id,
        { auth: id === 'fake-a' ? 'subscription' : auth },
      ]),
    ),
  } as unknown as AgentConfig;
  return { media, jobs: mediaJobs(agentSetup(registry, config, hostInternals)) };
}

/** What a call threw, synchronously or as a rejection. */
async function failure(call: () => unknown): Promise<AgentError> {
  try {
    await call();
  } catch (error) {
    if (error instanceof AgentError) return error;
    throw error;
  }
  throw new Error('the call did not fail');
}

const ID = /^(image|video)\.([A-Za-z0-9-]+)\.([0-9a-z]+)\.([0-9a-z]+)\.([A-Za-z0-9_-]+)$/;

describe.each(KINDS)('a %s job: its id and get(id)', (kind) => {
  it('resolves on acceptance with a self-describing id and its meta, after one submit and no read', async () => {
    fakeClock(1_800_000_123_456);
    const { media, jobs } = made();
    const job = await jobs.create(kind, { input: INPUT, model: CATEGORY[kind] });
    const parts = ID.exec(job.id);
    expect(parts).not.toBeNull();
    expect(parts![1]).toBe(kind);
    expect(parts![2]).toBe('fake-media');
    expect(parseInt(parts![3]!, 36)).toBe(1_800_000_123);
    expect(parts![4]).toBe('1');
    expect(job.id.length).toBeLessThanOrEqual(defaults.mediaJobIdChars);
    expect(encodeURIComponent(job.id)).toBe(job.id);
    expect(job.kind).toBe(kind);
    expect(job.meta).toEqual({
      provider: 'fake-media',
      endpoint: `fake-${kind}`,
      providerJobId: 'job-1',
      category: CATEGORY[kind],
      submittedAt: new Date(1_800_000_123_456).toISOString(),
    });
    expect(media.calls.map((call) => call.method)).toEqual(['submit']);
    expect(media.of('submit')[0]).toMatchObject({
      key: KEY,
      request: { kind, endpoint: `fake-${kind}`, effort: 'high', input: INPUT },
    });
    expect(job.id).not.toContain(KEY);
  });

  it('get(id) is synchronous, makes no request, and gives the job with what the id carries', async () => {
    fakeClock(1_800_000_123_456);
    const { media, jobs } = made();
    const job = await jobs.create(kind, { input: INPUT, model: CATEGORY[kind] });
    const found = jobs.get(kind, job.id);
    expect(found).not.toBeInstanceOf(Promise);
    expect(media.calls).toHaveLength(1);
    expect(found.id).toBe(job.id);
    expect(found.kind).toBe(kind);
    expect(found.meta).toEqual({
      provider: 'fake-media',
      endpoint: `fake-${kind}`,
      providerJobId: 'job-1',
      submittedAt: new Date(1_800_000_123_000).toISOString(),
    });
  });

  it('get(id) refuses as invalid a malformed id, one too long and an unknown version, sending nothing', async () => {
    const { media, jobs } = made();
    const job = await jobs.create(kind, { input: INPUT, model: CATEGORY[kind] });
    const [, provider, submitted, , payload] = job.id.split('.');
    const malformed = [
      '',
      'nonsense',
      `${kind}.${provider!}.${submitted!}.1`,
      `${kind}.${provider!}.${submitted!}.1.${payload!}.extra`,
      `${kind}.${provider!}.!!.1.${payload!}`,
      `${kind}.${provider!}.${submitted!}.1.${payload!}=`,
      `${kind}.${provider!}.${submitted!}.1.${payload!}`.padEnd(defaults.mediaJobIdChars + 1, 'A'),
      `${kind}.${provider!}.${submitted!}.1.${Buffer.from('not json').toString('base64url')}`,
    ];
    for (const id of malformed) {
      const error = await failure(() => jobs.get(kind, id));
      expect(error.kind, id).toBe('invalid');
    }
    const version = await failure(() =>
      jobs.get(kind, `${kind}.${provider!}.${submitted!}.9.${payload!}`),
    );
    expect(version).toMatchObject({ kind: 'invalid' });
    expect(version.message).toContain('version');
    expect(media.calls).toHaveLength(1);
  });

  it('get(id) refuses an id of the other kind, naming both kinds', async () => {
    const { jobs } = made();
    const job = await jobs.create(kind, { input: INPUT, model: CATEGORY[kind] });
    const error = await failure(() => jobs.get(OTHER[kind], job.id));
    expect(error.kind).toBe('invalid');
    expect(error.message).toContain(kind);
    expect(error.message).toContain(OTHER[kind]);
  });

  it('get(id) refuses a provider the build lacks, and one the agent declares no harness for', async () => {
    const { jobs } = made();
    const job = await jobs.create(kind, { input: INPUT, model: CATEGORY[kind] });
    const lacking = made({}, { media: 'none' });
    const missing = await failure(() => lacking.jobs.get(kind, job.id));
    expect(missing.kind).toBe('invalid');
    expect(missing.message).toContain('fake-media');
    const unkeyed = made({}, { harnesses: ['fake-a'] });
    const undeclared = await failure(() => unkeyed.jobs.get(kind, job.id));
    expect(undeclared.kind).toBe('invalid');
    expect(undeclared.message).toContain('fake-media');
    const foreign = await failure(() => jobs.get(kind, job.id.replace('fake-media', 'other')));
    expect(foreign.kind).toBe('invalid');
    expect(unkeyed.media.calls).toEqual([]);
  });
});

describe.each(KINDS)('a %s job: status()', (kind) => {
  it('one poll: in progress, finished with its files and cost, or failed with its error and cost', async () => {
    const failed = new AgentError('refusal', 'the provider refused it');
    const { media, jobs } = made({
      poll: [
        inProgress(),
        finished('https://files.example/out-1.png'),
        { status: 'failed', error: failed, cost: { usd: 0, source: 'estimated' } },
      ],
    });
    const job = await jobs.create(kind, { input: INPUT, model: CATEGORY[kind] });
    await expect(job.status()).resolves.toEqual({ status: 'in_progress' });
    const done = await job.status();
    expect(done).toMatchObject({
      status: 'finished',
      files: [{ url: 'https://files.example/out-1.png', type: 'image/png', width: 8, height: 8 }],
      cost: { usd: 0.04, source: 'estimated' },
    });
    await expect(job.status()).resolves.toEqual({
      status: 'failed',
      error: { kind: 'refusal', message: 'the provider refused it' },
      cost: { usd: 0, source: 'estimated' },
    });
    expect(media.of('poll')).toHaveLength(3);
    expect(media.of('poll')[0]).toMatchObject({ key: KEY, job: { providerJobId: 'job-1' } });
  });

  it('a finished file’s bytes() fetches it through the adapter, with the caller’s signal', async () => {
    const { media, jobs } = made({ poll: [finished()], fetchFile: [new Uint8Array([9, 9])] });
    const job = await jobs.create(kind, { input: INPUT, model: CATEGORY[kind] });
    const state = await job.status();
    if (state.status !== 'finished') throw new Error('not finished');
    const signal = new AbortController().signal;
    await expect(state.files[0]!.bytes({ signal })).resolves.toEqual(new Uint8Array([9, 9]));
    expect(media.of('fetchFile')[0]).toMatchObject({
      file: { url: 'https://files.example/out-1.png' },
      signal,
    });
  });

  it('a poll that fails, gets no reply or is ended by its signal rejects, and the job stays in progress', async () => {
    const { jobs } = made({
      poll: [
        new PollFailure('transient', 'fal answered 503', { replied: true }),
        new PollFailure('transient', 'no reply', { replied: false }),
        inProgress(),
      ],
    });
    const job = await jobs.create(kind, { input: INPUT, model: CATEGORY[kind] });
    await expect(job.status()).rejects.toMatchObject({ kind: 'transient' });
    await expect(job.status()).rejects.toMatchObject({ kind: 'transient' });
    const ended = new AbortController();
    ended.abort(new AgentError('aborted', 'the caller ended it'));
    await expect(job.status({ signal: ended.signal })).rejects.toMatchObject({ kind: 'aborted' });
    await expect(job.status()).resolves.toEqual({ status: 'in_progress' });
  });
});

describe.each(KINDS)('a %s job: the age rule (mediaJobMaxAgeS) on a fake clock', (kind) => {
  const AGED = defaults.mediaJobMaxAgeS * 1000 + 1000;
  const closed = {
    status: 'failed',
    error: { kind: 'unknown', message: 'the provider no longer answers for this job' },
    cost: { source: 'unknown' },
  };

  async function aged(script: FakeMediaScript) {
    fakeClock();
    const { jobs, media } = made(script);
    const job = await jobs.create(kind, { input: INPUT, model: CATEGORY[kind] });
    vi.setSystemTime(Date.now() + AGED);
    return { job, media };
  }

  it('closes an old job whose read answered in progress', async () => {
    const { job } = await aged({ poll: [inProgress()] });
    await expect(job.status()).resolves.toEqual(closed);
  });

  it('closes an old job whose read got a reply that failed it, other than 401, 403 or 429', async () => {
    const { job } = await aged({
      poll: [new PollFailure('transient', 'fal answered 502 with no body', { replied: true })],
    });
    await expect(job.status()).resolves.toEqual(closed);
  });

  it.each([
    ['401 or 403', 'auth'],
    ['429', 'limit'],
  ] as const)('leaves an old job open on a %s: it is polled again', async (_, errorKind) => {
    const { job } = await aged({
      poll: [new PollFailure(errorKind, 'the key', { replied: true }), inProgress()],
    });
    await expect(job.status()).rejects.toMatchObject({ kind: errorKind });
    const state = await job.wait({ timeoutMs: 1 });
    expect(state.status).not.toBe('in_progress');
  });

  it('leaves an old job open on a read with no reply, and on one its signal ended', async () => {
    const { job } = await aged({
      poll: [new PollFailure('transient', 'no reply', { replied: false })],
    });
    await expect(job.status()).rejects.toMatchObject({ kind: 'transient' });
    const ended = new AbortController();
    ended.abort(new AgentError('aborted', 'ended'));
    await expect(job.status({ signal: ended.signal })).rejects.toMatchObject({ kind: 'aborted' });
  });

  it('leaves a job one second short of the age open', async () => {
    fakeClock();
    const { jobs } = made({ poll: [inProgress()] });
    const job = await jobs.create(kind, { input: INPUT, model: CATEGORY[kind] });
    vi.setSystemTime(Date.now() + defaults.mediaJobMaxAgeS * 1000 - 1000);
    await expect(job.status()).resolves.toEqual({ status: 'in_progress' });
  });

  it('applies to a job from get(id), its age read from the id', async () => {
    const { job, media } = await aged({ poll: [inProgress()] });
    const { jobs } = { jobs: made({ poll: [inProgress()] }).jobs };
    await expect(jobs.get(kind, job.id).status()).resolves.toEqual(closed);
    expect(media.of('poll')).toHaveLength(0);
  });
});

describe('the poll schedule’s honoured Retry-After', () => {
  it('a Retry-After of 0 keeps the doubling schedule: the larger wait wins, as on text retries', () => {
    const schedule = new PollSchedule();
    expect([0, 0, 0, 0].map((ms) => schedule.after(ms))).toEqual([1000, 2000, 4000, 8000]);
  });

  it('a Retry-After longer than the schedule replaces it, up to RETRY_AFTER_MAX_MS', () => {
    const schedule = new PollSchedule();
    expect(schedule.after(5000)).toBe(5000);
    expect(schedule.after(3_600_000)).toBe(RETRY_AFTER_MAX_MS);
    expect(schedule.after()).toBe(4000);
  });
});

describe.each(KINDS)('a %s job: wait() and the poll schedule', (kind) => {
  async function waiting(script: FakeMediaScript) {
    fakeClock();
    const { jobs, media } = made(script);
    const job = await jobs.create(kind, { input: INPUT, model: CATEGORY[kind] });
    return { job, media, start: Date.now() };
  }
  const offsets = (media: FakeMedia, start: number): number[] =>
    media.of('poll').map((call) => call.at - start);

  it('polls at once, then after 1, 2, 4 and 8 s, then every 10 s, and resolves at the first final answer', async () => {
    const { job, media, start } = await waiting({
      poll: [...Array.from({ length: 7 }, () => inProgress()), finished()],
    });
    const waited = job.wait();
    await vi.advanceTimersByTimeAsync(60_000);
    await expect(waited).resolves.toMatchObject({ status: 'finished' });
    expect(offsets(media, start)).toEqual([0, 1000, 3000, 7000, 15_000, 25_000, 35_000, 45_000]);
  });

  it('honours the adapter’s retryAfterMs for the next poll', async () => {
    const { job, media, start } = await waiting({
      poll: [inProgress(5000), inProgress(), finished()],
    });
    const waited = job.wait();
    await vi.advanceTimersByTimeAsync(20_000);
    await expect(waited).resolves.toMatchObject({ status: 'finished' });
    expect(offsets(media, start)).toEqual([0, 5000, 7000]);
  });

  it('a fal 429 whose Retry-After is a far date puts the next poll RETRY_AFTER_MAX_MS later at most, as text retries', async () => {
    fakeClock();
    // fal's own adapter reads the header: an hour away.
    const far = new Date(Date.now() + 3_600_000).toUTCString();
    const double = falDouble({
      status: [{ status: 429, headers: { 'retry-after': far }, body: { detail: 'slow down' } }],
    });
    const limited = await createFalMedia({ fetch: double.fetch })
      .poll({ apiKey: KEY }, JOB)
      .then(
        () => undefined,
        (error: unknown) => error as PollFailure,
      );
    expect(limited?.retryAfterMs).toBe(3_600_000);
    const { job, media, start } = await waiting({ poll: [limited!, finished()] });
    const waited = job.wait();
    await vi.advanceTimersByTimeAsync(RETRY_AFTER_MAX_MS);
    expect(offsets(media, start)).toEqual([0, RETRY_AFTER_MAX_MS]);
    await vi.advanceTimersByTimeAsync(defaults.mediaWaitMs);
    await expect(waited).resolves.toMatchObject({ status: 'finished' });
  });

  it('a failed poll does not end the wait; at mediaWaitMs, its default, it answers in progress with the last error', async () => {
    const { job, media } = await waiting({
      poll: [new PollFailure('auth', 'fal answered 401', { replied: true })],
    });
    let settled = false;
    const waited = job.wait().finally(() => (settled = true));
    await vi.advanceTimersByTimeAsync(defaults.mediaWaitMs - 1);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await expect(waited).resolves.toEqual({
      status: 'in_progress',
      lastError: { kind: 'auth', message: 'fal answered 401' },
    });
    expect(media.of('poll').length).toBeGreaterThan(80);
    expect(media.of('poll').length).toBeLessThan(100);
  });

  it('answers in progress with no lastError when no poll failed', async () => {
    const { job } = await waiting({ poll: [inProgress()] });
    const waited = job.wait({ timeoutMs: 30_000 });
    await vi.advanceTimersByTimeAsync(30_000);
    await expect(waited).resolves.toEqual({ status: 'in_progress' });
  });

  it('answers in progress with no lastError when a poll succeeded after the failed one', async () => {
    const { job, media } = await waiting({
      poll: [new PollFailure('auth', 'fal answered 401', { replied: true }), inProgress()],
    });
    const waited = job.wait({ timeoutMs: 30_000 });
    await vi.advanceTimersByTimeAsync(30_000);
    await expect(waited).resolves.toEqual({ status: 'in_progress' });
    expect(media.of('poll').length).toBeGreaterThan(1);
  });

  it('a poll with no reply after mediaFailMs fails that poll only, and the wait polls again', async () => {
    const { job, media, start } = await waiting({ poll: ['never', finished()] });
    const waited = job.wait();
    await vi.advanceTimersByTimeAsync(defaults.mediaFailMs + 2000);
    await expect(waited).resolves.toMatchObject({ status: 'finished' });
    expect(offsets(media, start)).toEqual([0, defaults.mediaFailMs + 1000]);
    expect(media.of('poll')[0]!.signal?.aborted).toBe(true);
  });

  it('records the no-reply poll as lastError when the timeout comes next', async () => {
    const { job } = await waiting({ poll: ['never'] });
    const waited = job.wait({ timeoutMs: defaults.mediaFailMs + 500 });
    await vi.advanceTimersByTimeAsync(defaults.mediaFailMs + 500);
    const state = await waited;
    expect(state).toMatchObject({ status: 'in_progress', lastError: { kind: 'transient' } });
  });

  it('rejects on its signal, and only then', async () => {
    const { job } = await waiting({ poll: [inProgress()] });
    const ender = new AbortController();
    const waited = job.wait({ signal: ender.signal });
    await vi.advanceTimersByTimeAsync(5000);
    ender.abort(new AgentError('aborted', 'enough'));
    await expect(waited).rejects.toMatchObject({ kind: 'aborted' });
  });

  it('each wait() starts the schedule at mediaPollMs again', async () => {
    const { job, media, start } = await waiting({ poll: [inProgress()] });
    const first = job.wait({ timeoutMs: 16_000 });
    await vi.advanceTimersByTimeAsync(16_000);
    await first;
    const again = Date.now();
    const second = job.wait({ timeoutMs: 4000 });
    await vi.advanceTimersByTimeAsync(4000);
    await second;
    expect(offsets(media, start)).toEqual([
      0,
      1000,
      3000,
      7000,
      15_000,
      again - start,
      again - start + 1000,
      again - start + 3000,
    ]);
  });
});

describe.each(KINDS)('a %s job: cancel()', (kind) => {
  it('sends one cancel request, and the job stays in progress until a final answer', async () => {
    const { media, jobs } = made({ poll: [inProgress(), finished()] });
    const job = await jobs.create(kind, { input: INPUT, model: CATEGORY[kind] });
    await job.cancel();
    expect(media.of('cancel')).toHaveLength(1);
    expect(media.of('cancel')[0]).toMatchObject({ key: KEY, job: { providerJobId: 'job-1' } });
    await expect(job.status()).resolves.toEqual({ status: 'in_progress' });
    await expect(job.status()).resolves.toMatchObject({ status: 'finished' });
    expect(media.of('cancel')).toHaveLength(1);
  });
});

describe.each(KINDS)('a %s job: before acceptance', (kind) => {
  it('a signal ended before the submit sends nothing: aborted, sent false', async () => {
    const { media, jobs } = made();
    const ender = new AbortController();
    ender.abort(new AgentError('aborted', 'the caller left'));
    const error = await failure(() =>
      jobs.create(kind, { input: INPUT, model: CATEGORY[kind], signal: ender.signal }),
    );
    expect(error).toMatchObject({ kind: 'aborted', sent: false });
    expect(media.calls).toEqual([]);
  });

  it('the signal reaches the adapter, which ends an upload with it', async () => {
    const { media, jobs } = made();
    const signal = new AbortController().signal;
    await jobs.create(kind, { input: INPUT, model: CATEGORY[kind], signal });
    expect(media.of('submit')[0]!.request!.signal).toBe(signal);
  });

  it('a refused submit moves to the next cell; the error that ends the call keeps the last one’s reason, and sent false only when no attempt sent', async () => {
    const unsent = made({
      submit: [
        new AgentError('limit', 'busy', { sent: false }),
        new AgentError('auth', 'no key', { sent: false }),
      ],
    });
    const both = await failure(() =>
      unsent.jobs.create(kind, { input: INPUT, model: CATEGORY[kind] }),
    );
    expect(both).toMatchObject({ kind: 'auth', sent: false });
    expect(unsent.media.of('submit').map((call) => call.request!.endpoint)).toEqual([
      `fake-${kind}`,
      `fake-${kind}-2`,
    ]);
    expect(both.attempts.map((attempt) => attempt.error.sent)).toEqual([false, false]);

    const mixed = made({
      submit: [new AgentError('limit', 'busy'), new AgentError('auth', 'no key', { sent: false })],
    });
    const once = await failure(() =>
      mixed.jobs.create(kind, { input: INPUT, model: CATEGORY[kind] }),
    );
    expect(once.kind).toBe('auth');
    expect(once.sent).toBeUndefined();

    const locked = made({
      submit: [
        new AgentError('limit', 'busy'),
        new AgentError('auth', 'locked', { reason: 'account_needs_top_up' }),
      ],
    });
    const last = await failure(() =>
      locked.jobs.create(kind, { input: INPUT, model: CATEGORY[kind] }),
    );
    expect(last.reason).toBe('account_needs_top_up');
  });

  it('a submit with no reply to read moves to no next cell', async () => {
    const { media, jobs } = made({
      submit: [new SubmitUnanswered('no reply', new TypeError('fetch failed'))],
    });
    const error = await failure(() => jobs.create(kind, { input: INPUT, model: CATEGORY[kind] }));
    expect(error.kind).toBe('transient');
    expect(media.of('submit')).toHaveLength(1);
  });

  it('an invalid submit moves to no next cell', async () => {
    const { media, jobs } = made({ submit: [new AgentError('invalid', 'bad input')] });
    await expect(jobs.create(kind, { input: INPUT, model: CATEGORY[kind] })).rejects.toMatchObject({
      kind: 'invalid',
    });
    expect(media.of('submit')).toHaveLength(1);
  });

  it('refuses a text category, and a provider that does not serve the kind, before anything is sent', async () => {
    const { media, jobs } = made();
    await expect(jobs.create(kind, { input: INPUT, model: 'review' })).rejects.toMatchObject({
      kind: 'invalid',
    });
    const narrow = made({ kinds: [OTHER[kind]] });
    const error = await failure(() =>
      narrow.jobs.create(kind, { input: INPUT, model: CATEGORY[kind] }),
    );
    expect(error.kind).toBe('invalid');
    expect(error.message).toContain(kind);
    expect([...media.calls, ...narrow.media.calls]).toEqual([]);
  });
});

describe('the agent’s doors', () => {
  function agent(media: FakeMedia) {
    const registry = fakeRegistry({
      harnesses: [keyed],
      providers: [testProvider, fakeMediaProvider],
      media: { 'fake-media': () => media.adapter },
      table: TABLE,
    });
    return createAgentFrom(
      registry,
      { harnesses: { 'fake-k': { auth: { provider: 'fake-media', apiKey: KEY } } } },
      hostInternals,
    );
  }

  it('agent.image() resolves an image job on acceptance; agent.image.get() finds it again', async () => {
    const media = createFakeMedia({ poll: [finished()] });
    const made = agent(media);
    const job = await made.image({ input: INPUT, model: 'image-high' });
    expect(job.kind).toBe('image');
    expect(media.calls.map((call) => call.method)).toEqual(['submit']);
    const found = made.image.get(job.id);
    await expect(found.status()).resolves.toMatchObject({ status: 'finished' });
  });

  it('agent.video() and agent.video.get() throw invalid: video is not built', async () => {
    const media = createFakeMedia();
    const made = agent(media);
    const image = await made.image({ input: INPUT, model: 'image-high' });
    for (const call of [
      () => made.video({ input: INPUT, model: 'video-high' }),
      () => made.video.get(image.id.replace(/^image/, 'video')),
    ]) {
      const error = await failure(call);
      expect(error.kind).toBe('invalid');
      expect(error.message).toContain('video is not built');
    }
    expect(media.calls.map((call) => call.method)).toEqual(['submit']);
  });

  it('agent.image.get() refuses a video id', () => {
    const made = agent(createFakeMedia());
    expect(() => made.image.get('video.fake-media.1.1.e30')).toThrow(AgentError);
  });
});
