import { toLocaleTag } from '@galanov-and-co/i18n';
import { makeTestEnv } from '@tests/helpers/test-env';
import { env } from 'cloudflare:workers';
import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';

import type { AppBindings } from '@/env';
import { ERROR_CODES } from '@/errors';
import { catalogFor } from '@/i18n/catalog';
import { DEFAULT_LOCALE } from '@/i18n/locales';
import { localizedMessage } from '@/i18n-message';

/** The keys of the product's `i18n/en.json`, read at config time (`tests/helpers/product-catalog.ts`). */
declare const __PRODUCT_MESSAGE_KEYS__: string[];

describe('error messages', () => {
  it('reads the product catalog', () => {
    expect(__PRODUCT_MESSAGE_KEYS__.length).toBeGreaterThan(0);
  });

  for (const code of ERROR_CODES) {
    it(`${code} has its user-facing message, error.${code}, in i18n/en.json`, () => {
      expect(__PRODUCT_MESSAGE_KEYS__).toContain(`error.${code}`);
    });
  }
});

describe('localizedMessage', () => {
  it("gives the code's message in the request's language and names the language", async () => {
    const app = new Hono<AppBindings>();
    app.get('/', async (c) => c.text(await localizedMessage(c, 'forbidden')));
    // `makeTestEnv` and `ASSETS`, not `makeAppBindings`: a worker scaffolded before workers opted in has no
    // `makeAppBindings`, and `add i18n` never writes `tests/helpers/test-env.ts`.
    const res = await app.request(
      '/',
      { headers: { 'Accept-Language': DEFAULT_LOCALE } },
      { ...makeTestEnv(), ASSETS: env.ASSETS },
    );
    const t = await catalogFor(env, toLocaleTag(DEFAULT_LOCALE), {
      mode: 'production',
      refuseUnkeptDates: true,
    });

    expect(res.headers.get('Content-Language')).toBe(DEFAULT_LOCALE);
    await expect(res.text()).resolves.toBe(t('error.forbidden'));
  });
});
