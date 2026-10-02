/**
 * Locale-segment arithmetic.
 *
 * Locales are named explicitly in every case rather than read off the project's
 * declaration: the subject takes them as an argument precisely so these
 * assertions describe the rule, not this project's manifest.
 */
import { describe, expect, it } from 'vitest';

import { basePrefixFromLocalizedPath, isLocaleSegment, stripLocalePrefix } from './locale-path.ts';

const LOCALES = ['en', 'de', 'pt-BR'];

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

  it('returns undefined instead of guessing on an unlocalized path', () => {
    expect(basePrefixFromLocalizedPath('/main/about/', '/about/', LOCALES)).toBeUndefined();
  });
});
