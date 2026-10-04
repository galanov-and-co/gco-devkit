import { describe, expect, it } from 'vitest';

import { classifyError } from '../src/errors.js';

describe('classifyError', () => {
  it('classifies an unrecognised object error as transient', () => {
    const err = new Error('boom');
    expect(classifyError(err)).toMatchObject({ kind: 'transient', cause: err });
  });

  it('is stateless: classifying the same error object twice returns the same kind', () => {
    const err = new Error('still broken');
    expect(classifyError(err)).toMatchObject({ kind: 'transient', cause: err });
    expect(classifyError(err)).toMatchObject({ kind: 'transient', cause: err });
  });

  it('classifies distinct error objects independently, and consistently with each other', () => {
    const a = new Error('a');
    const b = new Error('b');
    expect(classifyError(a)).toMatchObject({ kind: 'transient', cause: a });
    expect(classifyError(b)).toMatchObject({ kind: 'transient', cause: b });
  });

  it('classifies a non-object thrown value as transient, consistently across calls', () => {
    expect(classifyError('a string error')).toMatchObject({
      kind: 'transient',
      cause: 'a string error',
    });
    expect(classifyError('a string error')).toMatchObject({
      kind: 'transient',
      cause: 'a string error',
    });
  });

  it('classifies a missing local harness as fatal', () => {
    const error = Object.assign(new Error('spawn codex ENOENT'), { code: 'ENOENT' });
    expect(classifyError(error)).toMatchObject({ kind: 'fatal', cause: error });
  });

  it('classifies null as transient', () => {
    expect(classifyError(null)).toMatchObject({ kind: 'transient', cause: null });
  });

  describe('Claude vendor shapes (SDKAssistantMessageError / result subtype)', () => {
    it.each(['rate_limit', 'overloaded'])('classifies "%s" as limit', (code) => {
      expect(classifyError({ provider: 'claude', code, cause: 'x' })).toMatchObject({
        kind: 'limit',
      });
    });

    it('carries until, computed from retryAfterMs, on a limit classification', () => {
      const before = Date.now();
      const result = classifyError({
        provider: 'claude',
        code: 'rate_limit',
        retryAfterMs: 30_000,
        cause: 'x',
      });
      expect(result.kind).toBe('limit');
      expect(result.until).toBeInstanceOf(Date);
      expect(result.until!.getTime()).toBeGreaterThanOrEqual(before + 30_000);
    });

    it('leaves until unset on a limit classification with no retryAfterMs (the SDK carries no structured retry-after)', () => {
      expect(
        classifyError({ provider: 'claude', code: 'overloaded', cause: 'x' }).until,
      ).toBeUndefined();
    });

    it.each(['authentication_failed', 'oauth_org_not_allowed', 'invalid_request'])(
      'classifies "%s" as fatal',
      (code) => {
        expect(classifyError({ provider: 'claude', code, cause: 'x' })).toMatchObject({
          kind: 'fatal',
        });
      },
    );

    it.each([
      'server_error',
      'account_on_hold',
      'unknown',
      'error_during_execution',
      'error_max_turns',
    ])('classifies "%s" as transient', (code) => {
      expect(classifyError({ provider: 'claude', code, cause: 'x' })).toMatchObject({
        kind: 'transient',
      });
    });
  });

  describe('Codex vendor shapes (CodexErrorInfo)', () => {
    it('classifies a wrapped missing app-server executable as fatal', () => {
      const cause = {
        code: -32000,
        message: 'spawn codex ENOENT',
        data: { systemCode: 'ENOENT' },
      };
      expect(classifyError({ provider: 'codex', info: null, cause })).toMatchObject({
        kind: 'fatal',
        cause,
      });
    });
    it.each(['rateLimitExceeded', 'usageLimitExceeded'])('classifies "%s" as limit', (info) => {
      expect(classifyError({ provider: 'codex', info, cause: 'x' })).toMatchObject({
        kind: 'limit',
      });
    });

    it.each(['unauthorized', 'badRequest'])('classifies "%s" as fatal', (info) => {
      expect(classifyError({ provider: 'codex', info, cause: 'x' })).toMatchObject({
        kind: 'fatal',
      });
    });

    it.each(['serverOverloaded', 'internalServerError', 'contextWindowExceeded', 'other'])(
      'classifies "%s" as transient',
      (info) => {
        expect(classifyError({ provider: 'codex', info, cause: 'x' })).toMatchObject({
          kind: 'transient',
        });
      },
    );

    it('classifies a null codexErrorInfo (no structured info) as transient', () => {
      expect(classifyError({ provider: 'codex', info: null, cause: 'x' })).toMatchObject({
        kind: 'transient',
      });
    });

    describe('object-shaped CodexErrorInfo variants (httpConnectionFailed and similar)', () => {
      it.each([
        'httpConnectionFailed',
        'responseStreamConnectionFailed',
        'responseStreamDisconnected',
        'responseTooManyFailedAttempts',
      ])('classifies %s carrying httpStatusCode 401 as fatal', (variant) => {
        expect(
          classifyError({
            provider: 'codex',
            info: { [variant]: { httpStatusCode: 401 } },
            cause: 'x',
          }),
        ).toMatchObject({ kind: 'fatal' });
      });

      it('classifies a non-401 httpStatusCode as transient', () => {
        expect(
          classifyError({
            provider: 'codex',
            info: { httpConnectionFailed: { httpStatusCode: 502 } },
            cause: 'x',
          }),
        ).toMatchObject({ kind: 'transient' });
      });

      it('classifies an object-shaped variant with no httpStatusCode as transient', () => {
        expect(
          classifyError({
            provider: 'codex',
            info: { activeTurnNotSteerable: { turnKind: 'exec' } },
            cause: 'x',
          }),
        ).toMatchObject({ kind: 'transient' });
      });
    });
  });

  describe('raw Node/HTTP-shaped errors, surfaced before either backend wraps them', () => {
    it('classifies status 429 as limit', () => {
      expect(classifyError({ status: 429 })).toMatchObject({ kind: 'limit' });
    });

    it.each([401, 403])('classifies status %d as fatal', (status) => {
      expect(classifyError({ status })).toMatchObject({ kind: 'fatal' });
    });

    it('classifies a 5xx status as transient', () => {
      expect(classifyError({ status: 503 })).toMatchObject({ kind: 'transient' });
    });

    it('classifies ECONNRESET as transient', () => {
      expect(classifyError({ code: 'ECONNRESET' })).toMatchObject({ kind: 'transient' });
    });

    it('classifies a recognised-shape error with no matching code or status as transient (the fallback)', () => {
      expect(classifyError({ code: 'EOTHER' })).toMatchObject({ kind: 'transient' });
    });
  });
});
