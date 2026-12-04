import { describe, expect, it } from 'vitest';

import {
  ApiError,
  ERROR_CODES,
  ERROR_STATUS,
  VALIDATION_FAILED,
  codeForStatus,
  errorEnvelope,
  validationErrorEnvelope,
} from '@/errors';

describe('error codes', () => {
  it('declares at least one code', () => {
    expect(ERROR_CODES.length).toBeGreaterThan(0);
  });

  for (const code of ERROR_CODES) {
    it(`${code} answers with an error status`, () => {
      expect(ERROR_STATUS[code]).toBeGreaterThanOrEqual(400);
    });
  }
});

describe('errorEnvelope', () => {
  it('carries the code and the developer-facing error, and no message without one', () => {
    expect(errorEnvelope('not_found', 'No route')).toStrictEqual({
      code: 'not_found',
      error: 'No route',
    });
  });

  it('carries the user-facing message when there is one', () => {
    expect(errorEnvelope('not_found', 'No route', 'Not found.')).toStrictEqual({
      code: 'not_found',
      error: 'No route',
      message: 'Not found.',
    });
  });
});

describe('validationErrorEnvelope', () => {
  // portfolio/rules/packages/openapi.md §10: every 422 is `RequestValidationErrorResponse`, whose enum is
  // `VALIDATION_FAILED` alone, and each error schema enumerates only the codes it can carry.
  it('is RequestValidationErrorResponse: VALIDATION_FAILED, the Workers error string, a detail and the fields', () => {
    expect(validationErrorEnvelope({ name: 'Required' })).toStrictEqual({
      code: 'VALIDATION_FAILED',
      error: 'Validation error',
      detail: 'Request validation failed',
      fields: { name: 'Required' },
    });
  });

  it('carries a code no ErrorEnvelope carries', () => {
    expect(VALIDATION_FAILED).toBe('VALIDATION_FAILED');
    expect(ERROR_CODES as readonly string[]).not.toContain(VALIDATION_FAILED);
    expect(Object.values(ERROR_STATUS)).not.toContain(422);
  });
});

describe('ApiError', () => {
  it('keeps its code and its developer-facing message', () => {
    const error = new ApiError('invalid_request', 'name is required');
    expect(error.code).toBe('invalid_request');
    expect(error.message).toBe('name is required');
    expect(error.name).toBe('ApiError');
  });
});

describe('codeForStatus', () => {
  it.each([
    [401, 'unauthorized'],
    [403, 'forbidden'],
    [404, 'not_found'],
    [429, 'rate_limited'],
    [400, 'invalid_request'],
    [405, 'invalid_request'],
    [413, 'invalid_request'],
    [415, 'invalid_request'],
    [500, 'internal'],
    [502, 'internal'],
    [503, 'internal'],
  ] as const)('names an HTTPException of status %i %s', (status, code) => {
    expect(codeForStatus(status)).toBe(code);
  });

  it('answers each code it names with that code’s own status', () => {
    for (const status of [401, 403, 404, 429]) {
      expect(ERROR_STATUS[codeForStatus(status)]).toBe(status);
    }
  });
});
