import { describe, expect, it, vi } from 'vitest';

import { LOCALE_COOKIE_NAME } from './cookie.js';
import {
  acceptLanguageTags,
  cookieValue,
  createLocaleRouter,
  isComponentRoot,
  localeRedirect,
} from './locale-router.js';

const options = {
  locales: ['en', 'de'] as const,
  componentRoot: '/marketing/',
};

/** The language the root redirects to for these request headers. */
function negotiated(
  headers: Record<string, string>,
  locales: readonly string[],
): string | undefined {
  const response = localeRedirect(new Request('https://example.test/', { headers }), {
    locales,
    componentRoot: '/',
  });
  return response?.headers.get('Location')?.replace('https://example.test/', '').replace(/\/$/, '');
}

describe('locale router', () => {
  it('reads the stored choice from the cookie named LOCALE_COOKIE_NAME, and from no other', () => {
    expect(LOCALE_COOKIE_NAME).toBe('locale');
    expect(negotiated({ Cookie: `${LOCALE_COOKIE_NAME}=de`, 'Accept-Language': 'fr' }, ['en', 'fr', 'de'])).toBe('de');
    expect(negotiated({ Cookie: 'lang=de', 'Accept-Language': 'fr' }, ['en', 'fr', 'de'])).toBe('fr');
  });

  it('reads and percent-decodes the shared locale cookie', () => {
    expect(cookieValue('theme=dark; locale=pt-BR', 'locale')).toBe('pt-BR');
    expect(cookieValue('locale=%E0%A4%A', 'locale')).toBeUndefined();
  });

  it('reads no cookie from an absent header, null (Headers.get) or undefined (Hono)', () => {
    expect(cookieValue(null, 'locale')).toBeUndefined();
    expect(cookieValue(undefined, 'locale')).toBeUndefined();
  });

  it.each([
    ['/', '/', true],
    ['/favicon.svg', '/', false],
    ['/marketing', '/marketing/', true],
    ['/marketing/', '/marketing/', true],
    ['/other/', '/marketing/', false],
    ['/marketing/de/', '/marketing/', false],
    ['/marketing/de/about/', '/marketing/', false],
  ])('matches only the configured component root: %s against %s', (pathname, root, expected) => {
    expect(isComponentRoot(pathname, root)).toBe(expected);
  });

  it('returns a non-cacheable 302 with cookie-aware variance', () => {
    const response = localeRedirect(
      new Request('https://example.test/marketing', {
        headers: { Cookie: 'locale=de', 'Accept-Language': 'en' },
      }),
      options,
    );

    expect(response?.status).toBe(302);
    expect(response?.headers.get('Location')).toBe('https://example.test/marketing/de/');
    expect(response?.headers.get('Cache-Control')).toBe('no-store');
    expect(response?.headers.get('Vary')).toBe('Accept-Language, Cookie');
  });

  /**
   * The negotiated redirect carries the request's query string.
   *
   * The site root is the entry point ad campaigns, referral links and shared
   * deep links land on, so dropping `url.search` there loses exactly the
   * parameters that were the point of the link — `?utm_source=…`, `?gclid=…`,
   * an invite token. It is also silent: the visitor still reaches a page.
   *
   * Whole `Location` values, never a substring: an assertion that the header
   * merely CONTAINS the query passes on a URL whose path is wrong.
   *
   * The fragment is absent from this table on purpose. A URL fragment is never
   * transmitted to the origin, so the Worker cannot preserve one and the
   * browser re-applies it to the redirect target itself.
   */
  it.each([
    ['no query', '/marketing', 'https://example.test/marketing/de/'],
    ['a bare ?', '/marketing?', 'https://example.test/marketing/de/'],
    ['one parameter', '/marketing?utm_source=x', 'https://example.test/marketing/de/?utm_source=x'],
    [
      'several parameters',
      '/marketing/?utm_source=x&gclid=abc',
      'https://example.test/marketing/de/?utm_source=x&gclid=abc',
    ],
    [
      'a percent-encoded value',
      '/marketing/?ref=a%20b%26c',
      'https://example.test/marketing/de/?ref=a%20b%26c',
    ],
    [
      'a value that looks like a path',
      '/marketing?next=/marketing/de/pricing/',
      'https://example.test/marketing/de/?next=/marketing/de/pricing/',
    ],
    ['a valueless key', '/marketing?debug', 'https://example.test/marketing/de/?debug'],
  ])(
    'preserves the query string across the negotiated redirect: %s',
    (_label, requestPath, expected) => {
      const response = localeRedirect(
        new Request(`https://example.test${requestPath}`, {
          headers: { Cookie: 'locale=de' },
        }),
        options,
      );

      expect(response?.status).toBe(302);
      expect(response?.headers.get('Location')).toBe(expected);
      expect(response?.headers.get('Cache-Control')).toBe('no-store');
      expect(response?.headers.get('Vary')).toBe('Accept-Language, Cookie');
    },
  );

  it('preserves the query string at a root component root too', () => {
    // The `/` branch of `isComponentRoot` is a separate return path from the
    // `/<name>/` one above, so it gets its own row rather than being assumed.
    const response = localeRedirect(
      new Request('https://example.test/?utm_source=x', {
        headers: { Cookie: 'locale=de' },
      }),
      { ...options, componentRoot: '/' },
    );

    expect(response?.headers.get('Location')).toBe('https://example.test/de/?utm_source=x');
  });

  it('does not redirect a localized deep link', () => {
    expect(
      localeRedirect(new Request('https://example.test/marketing/de/'), options),
    ).toBeUndefined();
  });

  it('orders Accept-Language by quality, then position, and drops wildcards and q=0', () => {
    expect(acceptLanguageTags('de;q=0.5, fr-CH, *, it;q=0, en;q=0.5, x;q=2')).toEqual([
      'fr-CH',
      'de',
      'en',
    ]);
    expect(acceptLanguageTags(null)).toEqual([]);
    expect(acceptLanguageTags(undefined)).toEqual([]);
  });

  it('reads the weight case-insensitively, as RFC 9110 does', () => {
    // `Q=0.1` read as no weight at all would be quality 1 and put `de` first.
    expect(acceptLanguageTags('de;Q=0.1, en;q=0.5, fr;Q=0')).toEqual(['en', 'de']);
  });

  it.each([
    ['a qvalue at its bounds', 'de;q=1.000, en;q=0.001, fr;q=1, it;q=0.', ['de', 'fr', 'en']],
    ['a hexadecimal weight', 'de;q=0x1, en;q=0.5', ['en']],
    ['a weight above 1', 'de;q=1.001, en;q=0.5', ['en']],
    ['four decimals', 'de;q=0.1234, en;q=0.5', ['en']],
    ['a leading dot', 'de;q=.5, en;q=0.5', ['en']],
    ['an empty weight', 'de;q=, en;q=0.5', ['en']],
    ['an exponent', 'de;q=1e0, en;q=0.5', ['en']],
    ['a sign', 'de;q=+0.5, en;q=0.5', ['en']],
    ['spaces around =', 'de;q = 0.5, en;q=0.5', ['en']],
    ['a space before =', 'de;Q =1, en;q=0.5', ['en']],
  ])('keeps only a range whose weight is an RFC 9110 qvalue: %s', (_label, header, expected) => {
    expect(acceptLanguageTags(header)).toEqual(expected);
  });

  it.each([
    [
      'a stored choice outranks Accept-Language',
      { Cookie: 'locale=de', 'Accept-Language': 'fr' },
      'de',
    ],
    ['Accept-Language through the package matcher', { 'Accept-Language': 'fr-CH, de;q=0.8' }, 'fr'],
    [
      'a stored choice not served falls to Accept-Language',
      { Cookie: 'locale=ja', 'Accept-Language': 'de' },
      'de',
    ],
    ['nothing served: en', { 'Accept-Language': 'xx' }, 'en'],
    ['no headers: en', {}, 'en'],
    ['zh-TW takes the Traditional script', { 'Accept-Language': 'zh-TW' }, 'zh-Hant'],
    ['a pseudo-locale header is never served', { 'Accept-Language': 'en-XA' }, 'en'],
    [
      'a pseudo-locale cookie is never served',
      { Cookie: 'locale=ar-XB', 'Accept-Language': 'fr' },
      'fr',
    ],
  ])('negotiates the root: %s', (_label, headers, expected) => {
    expect(negotiated(headers, ['en', 'fr', 'de', 'zh-Hans', 'zh-Hant'])).toBe(expected);
  });

  it('drops a pseudo-locale before matching, so ar-XB never reaches ar', () => {
    expect(negotiated({ 'Accept-Language': 'ar-XB' }, ['en', 'ar'])).toBe('en');
    expect(negotiated({ Cookie: 'locale=AR-xb', 'Accept-Language': 'ar' }, ['en', 'ar'])).toBe(
      'ar',
    );
  });

  it.each(['%20ar-XB', 'ar-XB%20', '%09AR-xb%0A'])('drops a padded pseudo-locale cookie, %s, as it does a bare one', (stored) => {
    // The matcher trims a tag before parsing it, so an untrimmed pseudo-locale check let `ar-XB` through to `ar`.
    expect(negotiated({ Cookie: `locale=${stored}` }, ['en', 'ar'])).toBe('en');
    expect(negotiated({ Cookie: `locale=${stored}`, 'Accept-Language': 'fr' }, ['en', 'ar', 'fr'])).toBe('fr');
  });

  it.each([
    'ar-Arab-XB',
    'ar-XB-u-nu-latn',
    'AR-arab-xb',
    'ar-XB-fonipa',
    'ar-XB-x-test',
    'ara-XB',
  ])('drops %s, a pseudo-locale the matcher would read as ar, from the cookie and from Accept-Language', (tag) => {
    expect(negotiated({ Cookie: `locale=${tag}` }, ['en', 'ar'])).toBe('en');
    expect(negotiated({ Cookie: `locale=${tag}`, 'Accept-Language': 'fr' }, ['en', 'ar', 'fr'])).toBe('fr');
    expect(negotiated({ 'Accept-Language': tag }, ['en', 'ar'])).toBe('en');
    expect(negotiated({ 'Accept-Language': `${tag}, fr;q=0.5` }, ['en', 'ar', 'fr'])).toBe('fr');
  });

  it('drops a pseudo region on any language, from either signal', () => {
    expect(negotiated({ Cookie: 'locale=fr-XA' }, ['en', 'fr'])).toBe('en');
    expect(negotiated({ 'Accept-Language': 'fr-XA, de;q=0.5' }, ['en', 'fr', 'de'])).toBe('de');
    expect(negotiated({ 'Accept-Language': 'en-Latn-XA, fr;q=0.5' }, ['en', 'fr'])).toBe('fr');
  });

  it.each(['ar-EG', 'ar-Arab', 'ar-u-nu-latn', 'ar-x-xb'])('still takes %s, which names no pseudo region, to ar', (tag) => {
    expect(negotiated({ Cookie: `locale=${tag}`, 'Accept-Language': 'fr' }, ['en', 'ar', 'fr'])).toBe('ar');
    expect(negotiated({ 'Accept-Language': `${tag}, fr;q=0.5` }, ['en', 'ar', 'fr'])).toBe('ar');
  });

  it('still honours a padded stored choice that is no pseudo-locale', () => {
    expect(negotiated({ Cookie: 'locale=%20ar%20', 'Accept-Language': 'fr' }, ['en', 'ar', 'fr'])).toBe('ar');
  });

  it('delegates every non-root request to static assets', async () => {
    const fetch = vi.fn().mockResolvedValue(new Response('asset'));
    const response = await createLocaleRouter(options).fetch(
      new Request('https://example.test/marketing/de/about/'),
      { ASSETS: { fetch } },
    );

    expect(fetch).toHaveBeenCalledOnce();
    expect(await response.text()).toBe('asset');
  });
});

/**
 * The entry point runs where there is no DOM: a Worker, an SSR middleware. Node has no `document` or `window`
 * either, so their absence alone proves nothing; here both are defined as getters that throw, the module is loaded
 * afresh beneath them, and every export is exercised. Any read of either, at load or at call time, fails the test.
 */
describe('without a DOM', () => {
  it('loads and negotiates without reading document or window', async () => {
    const touched: string[] = [];
    for (const name of ['document', 'window']) {
      Object.defineProperty(globalThis, name, {
        configurable: true,
        get() {
          touched.push(name);
          throw new Error(`the router read ${name}`);
        },
      });
    }
    try {
      vi.resetModules();
      const routing = await import('./index.js');
      const fetch = vi.fn().mockResolvedValue(new Response('asset'));
      const router = routing.createLocaleRouter({ locales: ['en', 'de'], componentRoot: '/' });

      const redirect = await router.fetch(
        new Request('https://example.test/', { headers: { Cookie: 'locale=de', 'Accept-Language': 'en' } }),
        { ASSETS: { fetch } },
      );
      const asset = await router.fetch(new Request('https://example.test/de/'), { ASSETS: { fetch } });

      expect(redirect.headers.get('Location')).toBe('https://example.test/de/');
      expect(await asset.text()).toBe('asset');
      expect(routing.cookieValue('locale=de', routing.LOCALE_COOKIE_NAME)).toBe('de');
      expect(routing.acceptLanguageTags('de, en;q=0.5')).toEqual(['de', 'en']);
      expect(routing.isComponentRoot('/', '/')).toBe(true);
      expect(touched).toEqual([]);
    } finally {
      for (const name of ['document', 'window']) Reflect.deleteProperty(globalThis, name);
    }
  });

  it('control: a read of document through the same trap fails', () => {
    Object.defineProperty(globalThis, 'document', {
      configurable: true,
      get() {
        throw new Error('the router read document');
      },
    });
    try {
      expect(() => (globalThis as { document?: unknown }).document).toThrow('the router read document');
    } finally {
      Reflect.deleteProperty(globalThis, 'document');
    }
  });
});
