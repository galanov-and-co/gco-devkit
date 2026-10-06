import { LANGUAGES } from '@galanov-and-co/i18n/registry';
import { describe, expect, it } from 'vitest';

import {
  SITEMAP_FILE_BYTES,
  SITEMAP_ROUTE_CHARS,
  isIndexable,
  pageOf,
  sitemapEntryLimit,
} from './indexing.ts';

describe('what search engines may index', () => {
  it('indexes a page of an indexed language that is not an app screen', () => {
    expect(isIndexable('fr', 'about/', ['en', 'fr'], ['account/'])).toBe(true);
  });

  it('keeps out a language outside the indexed set and an app screen', () => {
    expect(isIndexable('en-XA', '', ['en', 'fr'])).toBe(false);
    expect(isIndexable('fr', 'account/', ['en', 'fr'], ['account/'])).toBe(false);
  });
});

describe('the page a URL addresses', () => {
  it('reads the language and route after the base', () => {
    expect(pageOf('https://x.test/fr/about/', '/', ['en', 'fr'])).toEqual({
      locale: 'fr',
      route: 'about/',
    });
    expect(pageOf('https://x.test/main/en/', '/main/', ['en'])).toEqual({
      locale: 'en',
      route: '',
    });
  });

  it('answers undefined outside the base or without a language', () => {
    expect(pageOf('https://x.test/other/en/', '/main/', ['en'])).toBeUndefined();
    expect(pageOf('https://x.test/about/', '/', ['en'])).toBeUndefined();
  });
});

describe('URLs per sitemap file', () => {
  it('caps a small language set at 2,000', () => {
    expect(sitemapEntryLimit(3, 'https://example.com')).toBe(2000);
  });

  it('keeps a file of longest-route entries under the byte limit with every registry language indexed', () => {
    const site = 'https://a-long-product-domain.example.com';
    const limit = sitemapEntryLimit(LANGUAGES.length, site);
    expect(limit).toBeLessThan(2000);

    const route = 'r'.repeat(SITEMAP_ROUTE_CHARS);
    const languages = Array.from(LANGUAGES, (_, i) => `l${String(i).padStart(6, '0')}`);
    const links = [...languages, 'x-default']
      .map(
        (tag) => `<xhtml:link rel="alternate" hreflang="${tag}" href="${site}/${tag}/${route}"/>`,
      )
      .join('');
    const entry = `<url><loc>${site}/en/${route}</loc>${links}</url>`;
    expect(limit * Buffer.byteLength(entry)).toBeLessThanOrEqual(SITEMAP_FILE_BYTES);
    expect((limit + 1) * Buffer.byteLength(entry)).toBeGreaterThan(SITEMAP_FILE_BYTES * 0.9);
  });
});
