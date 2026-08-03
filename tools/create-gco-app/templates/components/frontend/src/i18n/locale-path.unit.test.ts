/**
 * Locale-segment arithmetic.
 *
 * Locales are named explicitly in every case rather than read off the project's
 * declaration: the subject takes them as an argument precisely so these
 * assertions describe the rule, not this project's manifest.
 */
import { describe, expect, it } from 'vitest';

import {
  basePrefixFromBaseUrl,
  basePrefixFromLocalizedPath,
  isLocaleSegment,
  pagePrefixes,
  stripLocalePrefix,
  swapLocaleInPath,
} from './locale-path.ts';

const LOCALES = ['en', 'de', 'pt-BR'];

/** `swapLocaleInPath` with the two arguments every case here shares. */
function swap(path: string, locale: string, basePrefix = ''): string {
  return swapLocaleInPath({ path, locale, locales: LOCALES, basePrefix });
}

describe('isLocaleSegment', () => {
  it('accepts a declared locale', () => {
    expect(isLocaleSegment('de', LOCALES)).toBe(true);
    expect(isLocaleSegment('pt-BR', LOCALES)).toBe(true);
  });

  it('rejects an undeclared segment', () => {
    expect(isLocaleSegment('fr', LOCALES)).toBe(false);
    expect(isLocaleSegment('', LOCALES)).toBe(false);
  });

  it('is case-sensitive, because a BCP 47 tag is canonically spelled', () => {
    expect(isLocaleSegment('pt-br', LOCALES)).toBe(false);
  });
});

describe('stripLocalePrefix', () => {
  it('removes a leading locale segment and keeps the leading slash', () => {
    expect(stripLocalePrefix('/de/blog/post/', LOCALES)).toBe('/blog/post/');
  });

  it('removes a leading locale segment from a slash-less path', () => {
    expect(stripLocalePrefix('en/_index.meta.ts', LOCALES)).toBe('_index.meta.ts');
  });

  it('leaves a bare locale path at the root, not empty', () => {
    expect(stripLocalePrefix('/de/', LOCALES)).toBe('/');
    expect(stripLocalePrefix('/de', LOCALES)).toBe('/');
  });

  it('handles a region-subtagged locale', () => {
    expect(stripLocalePrefix('/pt-BR/about/', LOCALES)).toBe('/about/');
  });

  it('leaves a path whose first segment is not a locale untouched', () => {
    // Safe to apply unconditionally, which is what lets the OG derivation run
    // the same code before and after a project declares a second locale.
    expect(stripLocalePrefix('/blog/post/', LOCALES)).toBe('/blog/post/');
    expect(stripLocalePrefix('/', LOCALES)).toBe('/');
    expect(stripLocalePrefix('', LOCALES)).toBe('');
  });

  it('does not strip a segment that merely starts with a locale', () => {
    expect(stripLocalePrefix('/english/', LOCALES)).toBe('/english/');
  });

  it('strips only the FIRST segment, not every occurrence', () => {
    expect(stripLocalePrefix('/de/de/', LOCALES)).toBe('/de/');
  });

  it('strips nothing when no locales are declared', () => {
    expect(stripLocalePrefix('/de/about/', [])).toBe('/de/about/');
  });
});

describe('pagePrefixes', () => {
  it('puts the unprefixed root first and the default locale next', () => {
    expect(pagePrefixes('en', LOCALES)).toEqual(['', 'en/', 'de/', 'pt-BR/']);
  });

  it('does not list the default locale twice', () => {
    expect(pagePrefixes('de', LOCALES)).toEqual(['', 'de/', 'en/', 'pt-BR/']);
  });

  it('degenerates cleanly for a single-locale project', () => {
    expect(pagePrefixes('en', ['en'])).toEqual(['', 'en/']);
  });
});

describe('basePrefixFromBaseUrl', () => {
  it('turns the domain root into an empty prefix', () => {
    expect(basePrefixFromBaseUrl('/')).toBe('');
  });

  it('accepts the base with or without its trailing slash', () => {
    // Astro emits both, depending on `trailingSlash`, and a prefix that kept a
    // missing slash would swallow the separator before the locale segment.
    expect(basePrefixFromBaseUrl('/main')).toBe('main/');
    expect(basePrefixFromBaseUrl('/main/')).toBe('main/');
  });

  it('handles a nested base', () => {
    expect(basePrefixFromBaseUrl('/apps/main/')).toBe('apps/main/');
  });

  it('produces exactly what swapLocaleInPath and localeUrlPatterns require', () => {
    // The point of the function: its output is passed straight into both, and
    // both throw on a leading slash or a missing trailing one.
    expect(basePrefixFromBaseUrl('/main').startsWith('/')).toBe(false);
    expect(basePrefixFromBaseUrl('/main').endsWith('/')).toBe(true);
  });
});

describe('basePrefixFromLocalizedPath', () => {
  it('derives the root base from a root-localized path', () => {
    expect(basePrefixFromLocalizedPath('/en/', '/en/', LOCALES)).toBe('');
    expect(basePrefixFromLocalizedPath('/de/about/', '/de/about/', LOCALES)).toBe('');
  });

  it('derives a nested serving base before the locale segment', () => {
    expect(basePrefixFromLocalizedPath('/main/en/', '/en/', LOCALES)).toBe('main/');
    expect(basePrefixFromLocalizedPath('/apps/main/pt-BR/about/', '/pt-BR/about/', LOCALES)).toBe(
      'apps/main/',
    );
  });

  it('does not mistake a locale-named component for the locale segment', () => {
    expect(basePrefixFromLocalizedPath('/en/de/', '/de/', LOCALES)).toBe('en/');
    expect(basePrefixFromLocalizedPath('/en/en/about/', '/en/about/', LOCALES)).toBe('en/');
  });

  it('survives an Astro fallback rewrite to the default locale', () => {
    expect(basePrefixFromLocalizedPath('/en/en/about/', '/de/about/', LOCALES)).toBe('en/');
  });

  it('returns undefined instead of guessing on an unlocalized path', () => {
    expect(basePrefixFromLocalizedPath('/main/about/', '/about/', LOCALES)).toBeUndefined();
  });
});

describe('swapLocaleInPath', () => {
  it('gives the site root a locale', () => {
    expect(swap('/', 'de')).toBe('/de/');
  });

  it('replaces the locale of a bare locale path', () => {
    expect(swap('/en/', 'de')).toBe('/de/');
  });

  it('replaces the locale of a nested path', () => {
    expect(swap('/en/blog/post/', 'de')).toBe('/de/blog/post/');
  });

  it('preserves the absence of a trailing slash', () => {
    // The scaffold does not fix a trailing-slash policy, so rewriting one form
    // into the other would either add a redirect hop or 404, depending on which
    // policy the project later chooses.
    expect(swap('/en/blog/post', 'de')).toBe('/de/blog/post');
  });

  it('carries the query string across', () => {
    expect(swap('/en/search/?q=astro&page=2', 'de')).toBe('/de/search/?q=astro&page=2');
  });

  it('carries the hash across', () => {
    expect(swap('/en/guide/#installation', 'de')).toBe('/de/guide/#installation');
  });

  it('carries query and hash together', () => {
    expect(swap('/en/guide/?q=1#installation', 'de')).toBe('/de/guide/?q=1#installation');
  });

  /**
   * The three cases above pass whether or not the query and the hash are split
   * off before the path is parsed — a `?` or `#` that follows a `/` never lands
   * inside the segment being matched, so the arithmetic survives ignoring it.
   * The three below are the ones that do not: each puts the separator DIRECTLY
   * against the locale segment, where a parser that has not removed it sees
   * `en?q=1` rather than `en`, fails to recognize a locale, and emits a path
   * with two locale segments in it.
   */
  it('splits the query off before matching the locale segment', () => {
    expect(swap('/en?q=1', 'de')).toBe('/de/?q=1');
  });

  it('splits the hash off before matching the locale segment', () => {
    expect(swap('/en#top', 'de')).toBe('/de/#top');
  });

  it('splits the hash off BEFORE the query, not after', () => {
    // A fragment may itself contain `?`. Taking the query first would cut this
    // path at `?b`, leaving `#a` glued to the locale segment.
    expect(swap('/en#a?b', 'de')).toBe('/de/#a?b');
  });

  it('replaces a locale that is neither the default nor the target', () => {
    expect(swap('/pt-BR/about/', 'de')).toBe('/de/about/');
  });

  it('is idempotent for the locale already in the path', () => {
    expect(swap('/de/about/', 'de')).toBe('/de/about/');
  });

  it('does not eat a first segment that merely looks like one', () => {
    // Only reachable if a project stops prefixing locales, but the failure
    // would be a silently deleted path segment rather than a wrong locale.
    expect(swap('/english/', 'de')).toBe('/de/english/');
  });

  it('keeps the serving prefix and swaps the segment after it', () => {
    expect(swap('/main/en/blog/', 'de', 'main/')).toBe('/main/de/blog/');
  });

  it('gives the serving prefix root a locale, with or without its trailing slash', () => {
    expect(swap('/main/', 'de', 'main/')).toBe('/main/de/');
    expect(swap('/main', 'de', 'main/')).toBe('/main/de/');
  });

  it('refuses a locale the project does not declare', () => {
    // Astro routes exactly the declared locales; anything else is a 404 that
    // looks like a working link.
    expect(() => swap('/en/', 'fr')).toThrow(/not a declared locale/);
  });

  it('says so plainly when the project declares no locales at all', () => {
    // The degenerate case a caller reaches by passing the wrong list: the
    // message has to name it rather than read `(declared: )`.
    expect(() =>
      swapLocaleInPath({ path: '/', locale: 'de', locales: [], basePrefix: '' }),
    ).toThrow(/declared: none/);
  });

  it('refuses a path that is not served under the base', () => {
    // Dropping the prefix produces a 404 on a Workers Static Assets deploy —
    // and the throw is why the switcher's anchor keeps its own href.
    expect(() => swap('/other/en/', 'de', 'main/')).toThrow(/not served under base/);
  });
});
