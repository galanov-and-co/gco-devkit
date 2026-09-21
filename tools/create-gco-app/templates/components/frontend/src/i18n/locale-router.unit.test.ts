import { describe, expect, it, vi } from 'vitest';

import {
  cookieValue,
  createLocaleRouter,
  isComponentRoot,
  localeRedirect,
  normalizeFallbackRewriteResponse,
} from './locale-router.ts';

const options = {
  locales: ['en', 'de'] as const,
  defaultLocale: 'en',
  componentRoot: '/marketing/',
};

describe('locale router', () => {
  it('reads and percent-decodes the shared locale cookie', () => {
    expect(cookieValue('theme=dark; locale=pt-BR', 'locale')).toBe('pt-BR');
    expect(cookieValue('locale=%E0%A4%A', 'locale')).toBeUndefined();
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

  it('normalizes Astro fallback rewrites without swallowing real redirects', async () => {
    const rewrite = normalizeFallbackRewriteResponse(
      new Response('fallback body', { status: 302, headers: { 'Content-Type': 'text/html' } }),
    );
    expect(rewrite.status).toBe(200);
    expect(rewrite.headers.get('Content-Type')).toBe('text/html');
    expect(await rewrite.text()).toBe('fallback body');

    const redirect = new Response(null, { status: 302, headers: { Location: '/en/' } });
    expect(normalizeFallbackRewriteResponse(redirect)).toBe(redirect);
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
