/**
 * The base-aware Paraglide URL patterns.
 *
 * These assertions are the only place the optional-group syntax is checked
 * against a real matcher. A malformed pattern does not throw — URLPattern
 * accepts it and simply matches nothing, which downstream reads as "this request
 * has no locale" and falls back to `baseLocale`. So every case here MATCHES a
 * URL rather than comparing pattern strings.
 */
import { describe, expect, it } from 'vitest';

import { localeUrlPatterns } from './url-patterns.ts';

/** Resolve a URL through one pattern list the way Paraglide's `url` strategy does. */
function localeOf(patterns: ReturnType<typeof localeUrlPatterns>, url: string): string | undefined {
  for (const { localized } of patterns) {
    for (const [locale, pattern] of localized) {
      if (new URLPattern({ pathname: pattern }).test({ pathname: new URL(url).pathname })) {
        return locale;
      }
    }
  }
  return undefined;
}

describe('localeUrlPatterns — a frontend served at the domain root', () => {
  const patterns = localeUrlPatterns({ basePrefix: '', locales: ['en', 'de'] });

  it('resolves the locale from the first path segment', () => {
    expect(localeOf(patterns, 'https://example.com/en/')).toBe('en');
    expect(localeOf(patterns, 'https://example.com/de/')).toBe('de');
  });

  it('resolves a nested page', () => {
    expect(localeOf(patterns, 'https://example.com/de/blog/post/')).toBe('de');
  });

  it('matches no locale at the unprefixed root', () => {
    expect(localeOf(patterns, 'https://example.com/')).toBeUndefined();
  });
});

describe('localeUrlPatterns — a frontend served under a base path', () => {
  const patterns = localeUrlPatterns({ basePrefix: 'main/', locales: ['en', 'de'] });

  it('resolves the locale from the segment AFTER the base', () => {
    // The whole point of the file: with the default patterns this is `undefined`
    // and every island silently hydrates in the base locale.
    expect(localeOf(patterns, 'https://example.com/main/de/')).toBe('de');
    expect(localeOf(patterns, 'https://example.com/main/en/')).toBe('en');
  });

  it('resolves a nested page under the base', () => {
    expect(localeOf(patterns, 'https://example.com/main/de/blog/post/')).toBe('de');
  });

  it('still resolves a base-less path, because the base group is optional', () => {
    // A frontend that owned the root and gained a sibling keeps working while
    // old links redirect.
    expect(localeOf(patterns, 'https://example.com/de/')).toBe('de');
  });

  it('does not read the base itself as a locale', () => {
    expect(localeOf(patterns, 'https://example.com/main/')).toBeUndefined();
  });
});

describe('localeUrlPatterns — the shapes that fail silently are rejected loudly', () => {
  it('rejects a basePrefix with a leading slash', () => {
    expect(() => localeUrlPatterns({ basePrefix: '/main/', locales: ['en'] })).toThrow(
      /must not start with/,
    );
  });

  it('rejects a basePrefix with no trailing slash', () => {
    expect(() => localeUrlPatterns({ basePrefix: 'main', locales: ['en'] })).toThrow(
      /must end with/,
    );
  });

  it('emits one localized entry per declared locale', () => {
    const patterns = localeUrlPatterns({ basePrefix: '', locales: ['en', 'de', 'pt-BR'] });
    expect(patterns).toHaveLength(1);
    expect(patterns[0]?.localized.map(([locale]) => locale)).toEqual(['en', 'de', 'pt-BR']);
  });
});
