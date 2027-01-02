// What marks a media request as never sent: a connection failure whose cause, at any depth of `cause` or of an
// `AggregateError`'s `errors`, is one the request could not have left on; and the id payload's base64url.
import { describe, expect, it } from 'vitest';

import { fromBase64Url, toBase64Url } from '../../src/base64url.js';
import { AgentError } from '../../src/errors.js';
import { neverSent, unsent } from '../../src/media-sent.js';

const coded = (code: string): Error => Object.assign(new Error(code), { code });

describe('neverSent', () => {
  it.each(['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED'])(
    'is true for %s, as the cause or deeper',
    (code) => {
      expect(neverSent(coded(code))).toBe(true);
      expect(neverSent(new TypeError('fetch failed', { cause: coded(code) }))).toBe(true);
      expect(
        neverSent(
          new TypeError('fetch failed', {
            cause: new AggregateError([coded('ETIMEDOUT'), coded(code)]),
          }),
        ),
      ).toBe(true);
    },
  );

  it.each([
    ['a reset', new TypeError('fetch failed', { cause: coded('ECONNRESET') })],
    ['no cause', new TypeError('fetch failed')],
    ['no error', 'fetch failed'],
    ['a timeout', coded('UND_ERR_HEADERS_TIMEOUT')],
  ])('is false for %s', (_, error) => {
    expect(neverSent(error)).toBe(false);
  });

  it('ends on a cause that cycles', () => {
    const error: Error & { cause?: unknown } = new Error('loop');
    error.cause = error;
    expect(neverSent(error)).toBe(false);
  });
});

describe('unsent', () => {
  it('marks an error sent: false, in its info too, keeping the rest', () => {
    const error = unsent(new AgentError('limit', 'slow down', { retryAfterMs: 5 }));
    expect(error).toMatchObject({
      kind: 'limit',
      message: 'slow down',
      retryAfterMs: 5,
      sent: false,
    });
    expect(error.info()).toEqual({
      kind: 'limit',
      message: 'slow down',
      retryAfterMs: 5,
      sent: false,
    });
  });

  it('keeps the reason', () => {
    const error = new AgentError('auth', 'locked', { reason: 'account_needs_top_up' });
    expect(unsent(error)).toMatchObject({ reason: 'account_needs_top_up', sent: false });
  });

  it('an error not marked has no sent', () => {
    expect(new AgentError('auth', 'no').info()).not.toHaveProperty('sent');
  });
});

describe('base64url', () => {
  it.each(['', 'a', '{"e":"x/y","r":"https://q.example/r/1"}', 'ünïcødé ✓', '??>>'])(
    'round-trips %j',
    (text) => {
      const encoded = toBase64Url(text);
      expect(encoded).toMatch(/^[A-Za-z0-9_-]*$/);
      expect(fromBase64Url(encoded)).toBe(text);
      expect(encoded).toBe(Buffer.from(text).toString('base64url'));
    },
  );

  it('refuses text that is not base64url', () => {
    expect(() => fromBase64Url('a+b/')).toThrow();
    expect(() => fromBase64Url('a')).toThrow();
  });
});
