import { describe, expect, it } from 'vitest';

import { alternateLinks } from './alternate-links.ts';

describe('alternateLinks', () => {
  it('emits reciprocal locale URLs and x-default for a nested route under a base', () => {
    const links = alternateLinks({
      locales: ['en', 'de'],
      activeLocale: 'de',
      defaultLocale: 'en',
      basePrefix: 'main/',
      path: '/about/',
      site: 'https://example.test',
    });

    expect(links.languageAlternates).toEqual([
      { hrefLang: 'en', href: 'https://example.test/main/en/about/' },
      { hrefLang: 'de', href: 'https://example.test/main/de/about/' },
      { hrefLang: 'x-default', href: 'https://example.test/main/en/about/' },
    ]);
    expect(links.localeAlternate).toEqual(['en_US']);
  });

  it('works at the domain root and excludes the active locale from OG alternates', () => {
    const links = alternateLinks({
      locales: ['en', 'de'],
      activeLocale: 'en',
      defaultLocale: 'en',
      basePrefix: '',
      path: '/',
      site: new URL('https://example.test'),
    });

    expect(links.languageAlternates).toEqual([
      { hrefLang: 'en', href: 'https://example.test/en/' },
      { hrefLang: 'de', href: 'https://example.test/de/' },
      { hrefLang: 'x-default', href: 'https://example.test/en/' },
    ]);
    expect(links.localeAlternate).toEqual(['de_DE']);
  });

  it('keeps x-default on the sole declared locale page', () => {
    const links = alternateLinks({
      locales: ['en'],
      activeLocale: 'en',
      defaultLocale: 'en',
      basePrefix: '',
      path: '/guide/',
      site: 'https://example.test',
    });

    expect(links.languageAlternates).toEqual([
      { hrefLang: 'en', href: 'https://example.test/en/guide/' },
      { hrefLang: 'x-default', href: 'https://example.test/en/guide/' },
    ]);
    expect(links.localeAlternate).toEqual([]);
  });
});
