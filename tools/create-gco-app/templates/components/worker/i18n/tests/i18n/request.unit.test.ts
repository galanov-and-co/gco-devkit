import { toLocaleTag } from '@galanov-and-co/i18n';
import { env } from 'cloudflare:workers';
import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';

import type { AppBindings } from '@/env';
import { catalogFor } from '@/i18n/catalog';
import { DEFAULT_LOCALE, LOCALES, USER_FACING_LOCALES } from '@/i18n/locales';
import { mergeVary, requestT } from '@/i18n/request';

/** The pseudo-locales `sync` resolves: their catalogs never upload, so the Worker must not pick one. */
const PSEUDO = LOCALES.filter((tag) => !(USER_FACING_LOCALES as readonly string[]).includes(tag));

function probe(): Hono<AppBindings> {
  const app = new Hono<AppBindings>();
  app.get('/', async (c) => {
    const t = await requestT(c);
    return c.text(t('error.not_found'));
  });
  return app;
}

async function get(
  acceptLanguage: string,
  mode: 'development' | 'production',
  cookie?: string,
): Promise<Response> {
  const headers: Record<string, string> = { 'Accept-Language': acceptLanguage };
  if (cookie !== undefined) headers['Cookie'] = cookie;
  return probe().request('/', { headers }, {
    ASSETS: env.ASSETS,
    I18N_MODE: mode,
    I18N_REFUSE_UNKEPT_DATES: true,
  } satisfies AppBindings['Bindings']);
}

describe('requestT', () => {
  it('resolves a message in the negotiated language and names it in Content-Language', async () => {
    const res = await get(`xx, ${DEFAULT_LOCALE};q=0.5`, 'production');
    const expected = await catalogFor(env, toLocaleTag(DEFAULT_LOCALE), {
      mode: 'production',
      refuseUnkeptDates: true,
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Language')).toBe(DEFAULT_LOCALE);
    expect(res.headers.get('Vary')).toBe('Accept-Language, Cookie');
    await expect(res.text()).resolves.toBe(expected('error.not_found'));
  });

  it('answers a pseudo-locale request in the default language, not a 500, even in development', async () => {
    expect(PSEUDO.length).toBeGreaterThan(0);
    const expected = await catalogFor(env, toLocaleTag(DEFAULT_LOCALE), { mode: 'development' });
    for (const pseudo of PSEUDO) {
      const res = await get(pseudo, 'development');
      expect(res.status, pseudo).toBe(200);
      expect(res.headers.get('Content-Language'), pseudo).toBe(DEFAULT_LOCALE);
      await expect(res.text()).resolves.toBe(expected('error.not_found'));
    }
  });

  it('answers in the language the locale cookie stores, over Accept-Language', async () => {
    const other = USER_FACING_LOCALES.find((tag) => tag !== DEFAULT_LOCALE);
    expect(other).toBeDefined();
    const res = await get(DEFAULT_LOCALE, 'production', `locale=${other}`);
    const expected = await catalogFor(env, toLocaleTag(String(other)), {
      mode: 'production',
      refuseUnkeptDates: true,
    });
    expect(res.headers.get('Content-Language')).toBe(other);
    await expect(res.text()).resolves.toBe(expected('error.not_found'));
  });
});

describe('mergeVary', () => {
  it('keeps every header name once, the first spelling and order, over any number of values', () => {
    expect(mergeVary('Accept-Language, Cookie', 'origin, cookie', 'Accept-Encoding')).toBe(
      'Accept-Language, Cookie, origin, Accept-Encoding',
    );
  });

  it('answers * when any value is *, since the response then varies on everything', () => {
    expect(mergeVary('Accept-Language, Cookie', '*')).toBe('*');
  });

  it('skips absent and empty values', () => {
    expect(mergeVary(null, ' , ', 'Origin', undefined)).toBe('Origin');
    expect(mergeVary(null)).toBe('');
  });
});
