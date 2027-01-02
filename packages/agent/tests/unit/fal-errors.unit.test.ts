// fal's failures as the package's error kinds (src/providers/fal/errors.ts): a reply carrying fal's error body,
// `detail` as an array or a string, is the job's outcome whatever its status. The 422 bodies are the four the live
// probe captured at `response_url`; the 429, the 5xx and the refusals, which no call provokes on purpose, are
// docs-shaped frames (tests/fixtures/fal/docs.json, each with its `ref`).
import { describe, expect, it } from 'vitest';

import { AgentError, PollFailure, type ErrorKind } from '../../src/errors.js';
import { falError, falStatusError } from '../../src/providers/fal/errors.js';
import { createFalMedia } from '../../src/providers/fal/media.js';
import {
  ENDPOINT,
  JOB,
  bare,
  docs,
  falDouble,
  jobReplies,
  probe,
  type Frame,
  type Script,
} from '../fake/fal-queue.js';

const ACCESS = { apiKey: 'a-key' };
const REQUEST = {
  kind: 'image',
  endpoint: ENDPOINT,
  input: { prompt: 'p', images: [new URL('https://files.example/ref.png')] },
} as const;
const detail = (...types: string[]): unknown => ({
  detail: types.map((type) => ({ loc: ['body'], msg: `a ${type}`, type })),
});
const text = (status: number): Frame => ({
  status,
  headers: {},
  body: { detail: 'a request error', error_type: 'bad_request' },
});

/** One poll of the job: the error a final answer carries, or the failed read's. */
async function endOf(script: Script): Promise<AgentError> {
  try {
    const polled = await createFalMedia({ fetch: falDouble(script).fetch }).poll(ACCESS, JOB);
    if (polled.status === 'failed') return polled.error;
    throw new Error(`the poll answered ${polled.status}`);
  } catch (thrown) {
    if (thrown instanceof AgentError) return thrown;
    throw thrown;
  }
}

describe('one fixture per kind', () => {
  it.each([
    ['auth', 401, { detail: 'Cannot access application "openai/gpt-image-2.5".' }],
    ['auth', 403, text(403).body],
    ['limit', docs.rateLimited429.status, docs.rateLimited429.body],
    ['invalid', probe.failedMissing.status, probe.failedMissing.body],
    ['invalid', docs.requestError404.status, docs.requestError404.body],
    ['refusal', docs.contentPolicy422.status, docs.contentPolicy422.body],
    ['refusal', docs.noMediaGenerated422.status, docs.noMediaGenerated422.body],
    ['transient', docs.generationTimeout504.status, docs.generationTimeout504.body],
    ['transient', docs.internalServerError500.status, docs.internalServerError500.body],
    ['transient', docs.requestTimeout504.status, docs.requestTimeout504.body],
  ] as [ErrorKind, number, unknown][])('%s: a %i carrying fal’s body', (kind, status, body) => {
    const error = falError(status, body);
    expect(error).toBeInstanceOf(AgentError);
    expect(error?.kind).toBe(kind);
  });

  it('the fixtures’ statuses are the ones fal documents', () => {
    expect([
      docs.rateLimited429.status,
      docs.contentPolicy422.status,
      docs.noMediaGenerated422.status,
      docs.generationTimeout504.status,
      docs.internalServerError500.status,
    ]).toEqual([429, 422, 422, 504, 500]);
  });
});

describe('a 422 maps by its first `detail[].type`', () => {
  it.each([
    ['failedMissing', 'missing'],
    ['failedGreaterThan', 'greater_than'],
    ['failedLiteralError', 'literal_error'],
    ['failedFileDownload', 'file_download_error'],
  ] as const)('the captured %s body (%s) is invalid', (name, type) => {
    const frame = probe[name];
    expect(frame.status).toBe(422);
    expect((frame.body as { detail: { type: string }[] }).detail[0]?.type).toBe(type);
    expect(falError(frame.status, frame.body)?.kind).toBe('invalid');
  });

  it('`[missing, content_policy_violation]` is invalid: the first type decides', () => {
    expect(falError(422, detail('missing', 'content_policy_violation'))?.kind).toBe('invalid');
    expect(falError(422, detail('content_policy_violation', 'missing'))?.kind).toBe('refusal');
  });

  it('a refusal type under another status keeps the status’s kind', () => {
    expect(falError(500, detail('content_policy_violation'))?.kind).toBe('transient');
  });
});

describe('the status decides everything else', () => {
  it.each([
    [400, 'invalid'],
    [401, 'auth'],
    [403, 'auth'],
    [404, 'invalid'],
    [405, 'invalid'],
    [422, 'invalid'],
    [429, 'limit'],
    [500, 'transient'],
    [502, 'transient'],
    [503, 'transient'],
    [504, 'transient'],
    [302, 'unknown'],
  ] as [number, ErrorKind][])('a %i with a `detail` string is %s', (status, kind) => {
    expect(falError(status, text(status).body)?.kind).toBe(kind);
    expect(falStatusError(status).kind).toBe(kind);
  });
});

describe('a cancel that took effect (from fal’s docs; seen live once with that body)', () => {
  it('a 499 carrying a `detail` string is aborted', () => {
    expect(falError(499, docs.clientCancelled499.body)?.kind).toBe('aborted');
  });

  it('`error_type` client_cancelled is aborted under any status', () => {
    expect(falError(400, { detail: 'cancelled', error_type: 'client_cancelled' })?.kind).toBe(
      'aborted',
    );
  });

  it('a bare 499 is a 4xx with no body of fal’s: invalid', () => {
    expect(falStatusError(499).kind).toBe('invalid');
  });
});

describe('what is not fal’s error body', () => {
  it.each([
    ['no body', undefined],
    ['null', null],
    ['a string', 'Bad Gateway'],
    ['an object without `detail`', { error: { type: 'authorization_error' } }],
    ['an empty `detail` string', { detail: '' }],
    ['an empty `detail` array', { detail: [] }],
    ['a `detail` that is a number', { detail: 7 }],
    ['a `detail` array of no objects', { detail: ['x'] }],
  ])('%s gives no error: the read is one without a reply', (_, body) => {
    expect(falError(503, body)).toBeUndefined();
  });
});

describe('the message', () => {
  it('names the type and fal’s text, and never the input the body echoes', () => {
    const error = falError(probe.failedMissing.status, probe.failedMissing.body);
    expect(error?.message).toBe('fal answered 422 missing: Field required');
    expect(error?.message).not.toContain('data:image');
  });

  it('carries a `detail` string, cut at 300 characters', () => {
    expect(falError(404, docs.requestError404.body)?.message).toBe(
      'fal answered 404: Request not found',
    );
    expect(falError(500, { detail: 'x'.repeat(1000) })?.message.length).toBeLessThanOrEqual(320);
  });
});

describe('a job’s kind, from the read that ended it', () => {
  it.each([
    ['failedMissing', 'invalid'],
    ['failedGreaterThan', 'invalid'],
    ['failedLiteralError', 'invalid'],
    ['failedFileDownload', 'invalid'],
  ] as const)(
    'a plain COMPLETED status, then the captured 422 %s at the result: %s',
    async (name, kind) => {
      expect((await endOf({ result: [probe[name]] })).kind).toBe(kind);
    },
  );

  it('a 2xx result with no `images` array is a failed read with a reply, unknown', async () => {
    for (const body of [{}, { images: 'none' }, { images: [] }, { images: [{}] }, 'ok', null]) {
      const error = await endOf({ result: [{ ...probe.result, body }] });
      expect(error).toBeInstanceOf(PollFailure);
      expect(error).toMatchObject({ kind: 'unknown', replied: true });
    }
  });

  it('the documented 504 generation_timeout at the result is transient', async () => {
    expect((await endOf({ result: [docs.generationTimeout504] })).kind).toBe('transient');
  });

  it('a bare 503 status read is a failed read with a reply, transient: it ends no job', async () => {
    const error = await endOf({ status: [bare(503)] });
    expect(error).toBeInstanceOf(PollFailure);
    expect(error).toMatchObject({ kind: 'transient', replied: true });
  });

  it('the staged 404 status read with a `detail` string sends the result read, whose 404 is final, invalid', async () => {
    const error = await endOf({
      status: [docs.requestError404],
      result: [jobReplies.frames.resultNotFound404],
    });
    expect(error).not.toBeInstanceOf(PollFailure);
    expect(error).toMatchObject({ kind: 'invalid' });
  });

  it('a refusal at the result is a refusal, though the status read a plain COMPLETED', async () => {
    expect((await endOf({ result: [docs.contentPolicy422] })).kind).toBe('refusal');
    expect((await endOf({ result: [docs.noMediaGenerated422] })).kind).toBe('refusal');
  });
});

describe('an account locked until a top-up', () => {
  const LOCKED = 'User is locked. Reason: TOP_UP';
  const locked = (headers: Record<string, string> = {}): Frame => ({
    status: 403,
    headers,
    body: { detail: LOCKED },
  });

  it.each([
    { name: 'the text seen live', status: 403, detail: LOCKED, reason: 'account_needs_top_up' },
    {
      name: 'the same in words',
      status: 403,
      detail: 'User is locked. Top up your balance.',
      reason: 'account_needs_top_up',
    },
    {
      name: 'a lock for another reason',
      status: 403,
      detail: 'User is locked. Reason: REVIEW',
      reason: undefined,
    },
    {
      name: 'a bad key',
      status: 401,
      detail: 'Cannot access application "openai/gpt-image-2.5".',
      reason: undefined,
    },
    {
      name: 'the words under a status that is no refusal of the key',
      status: 404,
      detail: LOCKED,
      reason: undefined,
    },
  ])('$name', ({ status, detail, reason }) => {
    const error = falError(status, { detail });
    expect(error?.reason).toBe(reason);
    expect(error?.info().reason).toBe(reason);
    expect(error?.kind).toBe(status === 404 ? 'invalid' : 'auth');
  });

  it('is on the error a submit throws, with a Retry-After or without, and on the one a failed read throws', async () => {
    const thrownBy = async (script: Script): Promise<unknown> =>
      createFalMedia({ fetch: falDouble(script).fetch })
        .submit(ACCESS, REQUEST)
        .catch((thrown: unknown) => thrown);
    const told = { kind: 'auth', reason: 'account_needs_top_up' };
    expect(await thrownBy({ submit: [locked()] })).toMatchObject(told);
    expect(await thrownBy({ submit: [locked({ 'retry-after': '5' })] })).toMatchObject(told);
    const read = await endOf({ status: [locked()] });
    expect(read).toBeInstanceOf(PollFailure);
    expect(read).toMatchObject(told);
  });
});

describe('a submit’s failure is its reply’s, read once', () => {
  it.each([
    ['a 401 with fal’s body', { status: 401, headers: {}, body: { detail: 'no' } }, 'auth'],
    ['a bare 401', bare(401), 'auth'],
    ['a bare 403', bare(403), 'auth'],
    ['the documented 429', docs.rateLimited429, 'limit'],
    ['a bare 429', bare(429), 'limit'],
    ['a 422 at the submit', probe.failedMissing, 'invalid'],
    ['a bare 404', bare(404), 'invalid'],
    ['a bare 500', bare(500), 'transient'],
    ['a redirect', { status: 307, headers: { location: 'https://example.com/' } }, 'unknown'],
  ] as [string, Frame, ErrorKind][])('%s is %s', async (_, reply, kind) => {
    const double = falDouble({ submit: [reply] });
    const error: unknown = await createFalMedia({ fetch: double.fetch })
      .submit(ACCESS, REQUEST)
      .catch((thrown: unknown) => thrown);
    expect((error as AgentError).kind).toBe(kind);
    expect(double.sent).toHaveLength(1);
  });
});
