import { toLocaleTag } from '@galanov-and-co/i18n';
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';

import { ApiError, ERROR_CODES, ERROR_STATUS, codeForStatus, errorEnvelope } from '@/errors';
import { catalogFor } from '@/i18n/catalog';

/** The keys of the product's `i18n/en.json`, read at config time (`tests/helpers/product-catalog.ts`). */
declare const __PRODUCT_MESSAGE_KEYS__: string[];

describe('error codes', () => {
  it('reads the product catalog', () => {
    expect(__PRODUCT_MESSAGE_KEYS__.length).toBeGreaterThan(0);
  });

  it('declares at least one code', () => {
    expect(ERROR_CODES.length).toBeGreaterThan(0);
  });

  for (const code of ERROR_CODES) {
    it(`${code} has its user-facing message, error.${code}, in i18n/en.json`, () => {
      expect(__PRODUCT_MESSAGE_KEYS__).toContain(`error.${code}`);
    });

    it(`${code} answers with an error status`, () => {
      expect(ERROR_STATUS[code]).toBeGreaterThanOrEqual(400);
    });
  }
});

describe('errorEnvelope', () => {
  it("carries the code, the developer-facing error and the code's message", async () => {
    const t = await catalogFor(env, toLocaleTag('en'), {
      mode: 'production',
      refuseUnkeptDates: true,
    });
    expect(errorEnvelope(t, 'not_found', 'No route')).toEqual({
      code: 'not_found',
      error: 'No route',
      message: t('error.not_found'),
    });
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
    [422, 'invalid_request'],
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
