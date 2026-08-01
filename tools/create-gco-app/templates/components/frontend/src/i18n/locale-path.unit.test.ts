/**
 * Locale-segment arithmetic.
 *
 * Locales are named explicitly in every case rather than read off the project's
 * declaration: the subject takes them as an argument precisely so these
 * assertions describe the rule, not this project's manifest.
 */
import { describe, expect, it } from 'vitest';

import { isLocaleSegment, pagePrefixes, stripLocalePrefix } from './locale-path.ts';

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
