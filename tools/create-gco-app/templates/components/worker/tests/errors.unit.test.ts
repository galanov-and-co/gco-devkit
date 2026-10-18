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
  it('names an HTTPException by its status, every answer a declared code', () => {
    expect(codeForStatus(404)).toBe('not_found');
    for (const status of [400, 401, 403, 405, 413, 415, 422, 429]) {
      expect(codeForStatus(status), String(status)).toBe('invalid_request');
    }
    for (const status of [500, 502, 503]) {
      expect(codeForStatus(status), String(status)).toBe('internal');
    }
  });
});
