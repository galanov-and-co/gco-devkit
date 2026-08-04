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
