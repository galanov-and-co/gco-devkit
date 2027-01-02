// classifyError: Pi surfaces a failed request as one string, whose only status is its prefix. The 401 and
// 400 strings are Pi's own, captured on fal with their two separators; the rest are built from the documented
// error bodies as the pinned pi-ai formats them (`utils/error-body.js` `formatProviderError`).
import { describe, expect, it } from 'vitest';

import { classifyError } from '../../src/errors.js';

/** Captured: a wrong key (`"401 {…}"`) and an unknown model id (`"400: {…}"`). */
const WRONG_KEY =
  '401 {"detail":"Cannot access application \\"openrouter/router\\". Authentication is required to access this application."}';
const UNKNOWN_MODEL =
  '400: {"message":"openai/does-not-exist-zz9 is not a valid model ID","code":400}';

/** One documented body under each separator Pi uses. */
const both = (status: number, body: string): string[] => [
  `${String(status)} ${body}`,
  `${String(status)}: ${body}`,
];

const cases: readonly { name: string; strings: readonly string[]; kind: string }[] = [
  { name: 'Pi’s captured 401, a wrong key', strings: [WRONG_KEY], kind: 'auth' },
  { name: 'Pi’s captured 400, an unknown model id', strings: [UNKNOWN_MODEL], kind: 'invalid' },
  {
    name: '401 under either separator',
    strings: both(401, '{"message":"No auth credentials found","code":401}'),
    kind: 'auth',
  },
  {
    name: '403 under either separator',
    strings: both(403, '{"message":"Key not permitted","code":403}'),
    kind: 'auth',
  },
  {
    name: '400 under either separator',
    strings: both(400, '{"message":"x is not a valid model ID","code":400}'),
    kind: 'invalid',
  },
  {
    name: '429 under either separator',
    strings: both(429, '{"message":"Rate limit exceeded","code":429}'),
    kind: 'limit',
  },
  {
    name: 'each 5xx under either separator',
    strings: [
      ...both(
        500,
        '{"detail":[{"loc":["body"],"msg":"Internal server error","type":"internal_server_error"}]}',
      ),
      ...both(502, '{"message":"Provider returned error","code":502}'),
      ...both(503, '{"message":"No available model provider","code":503}'),
      ...both(
        504,
        '{"detail":[{"loc":["body"],"msg":"Generation timeout","type":"generation_timeout"}]}',
      ),
      '503 status code (no body)',
    ],
    kind: 'transient',
  },
  {
    name: 'a failed connection, a timeout and a cut stream',
    strings: [
      'Connection error.',
      'fetch failed',
      'connect ECONNREFUSED 127.0.0.1:9',
      'read ECONNRESET',
      'Request timed out.',
      'Provider finish_reason: network_error',
      'Stream ended without finish_reason',
    ],
    kind: 'transient',
  },
  {
    name: 'a content-policy body, whatever its status',
    strings: [
      ...both(
        422,
        '{"detail":[{"loc":["body","prompt"],"msg":"The content could not be processed because it contained material flagged by a content checker.","type":"content_policy_violation","url":"https://docs.fal.ai/errors#content_policy_violation"}]}',
      ),
      ...both(
        403,
        '{"message":"Input flagged","code":403,"metadata":{"reasons":["violence"],"flagged_input":"…","provider_name":"p","model_slug":"m"}}',
      ),
      'Provider finish_reason: content_filter',
    ],
    kind: 'refusal',
  },
  {
    name: 'anything else',
    strings: [
      '402: {"message":"Insufficient credits","code":402}',
      '404 {"detail":"Not Found"}',
      '422 {"detail":[{"loc":["body","model"],"msg":"Field required","type":"missing"}]}',
      'Provider returned an error stop reason',
      'something 500 went wrong',
      'model said 429',
      '',
    ],
    kind: 'unknown',
  },
];

describe('classifyError', () => {
  for (const { name, strings, kind } of cases) {
    it(`${name} → ${kind}`, () => {
      expect(strings.length).toBeGreaterThan(0);
      for (const string of strings) {
        const error = classifyError(string);
        expect({ string, kind: error.kind }).toEqual({ string, kind });
      }
    });
  }

  it('keeps Pi’s string as the message, and names an empty one', () => {
    expect(classifyError(UNKNOWN_MODEL).message).toBe(UNKNOWN_MODEL);
    expect(classifyError('').message).toBe('Pi reported a failed request with no detail');
  });

  it('carries no reset time and no retry delay: Pi’s string holds neither header', () => {
    for (const string of cases.flatMap((c) => c.strings)) {
      const error = classifyError(string);
      expect(error.resetsAt).toBeUndefined();
      expect(error.retryAfterMs).toBeUndefined();
    }
  });

  it('tells an account locked until a top-up from a bad key', () => {
    const locked = '{"detail":"User is locked. Reason: TOP_UP"}';
    for (const string of both(403, locked))
      expect(classifyError(string)).toMatchObject({ kind: 'auth', reason: 'account_needs_top_up' });
    expect(classifyError(WRONG_KEY).reason).toBeUndefined();
    expect(classifyError(`500 ${locked}`).reason).toBeUndefined();
  });

  it('reads the status only at the start of the string', () => {
    expect(classifyError('upstream said: 401 {"detail":"x"}').kind).toBe('unknown');
    expect(classifyError('4010 {"detail":"x"}').kind).toBe('unknown');
    expect(classifyError('401').kind).toBe('auth');
  });
});
