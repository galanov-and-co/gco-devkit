/**
 * `textDirection` and `openGraphLocale` are DERIVED, not constant.
 *
 * ## Why this file carries an inversion assertion
 *
 * No locale this scaffold ships is right-to-left, and none will be until a
 * project enters an RTL market. So in a generated project's own build, a `dir`
 * that is derived and a `dir` that is the literal `'ltr'` produce byte-identical
 * output — the difference is unobservable exactly where it would be checked.
 * `inverts` below is the assertion that can only pass on a real derivation: it
 * compares two locales' answers to each other rather than to a constant.
 *
 * The same holds for `openGraphLocale`, which replaced a hardcoded `'en_US'`.
 */
import { describe, expect, it } from 'vitest';

import { openGraphLocale, textDirection } from './document-locale.ts';

describe('textDirection', () => {
  it.each([
    ['en', 'ltr'],
    ['de', 'ltr'],
    ['pt-BR', 'ltr'],
    ['ja', 'ltr'],
    ['ru', 'ltr'],
    // The pseudo-locale is accented Latin, never RTL.
    ['en-XA', 'ltr'],
    ['ar', 'rtl'],
    ['he', 'rtl'],
    ['fa', 'rtl'],
    ['ur', 'rtl'],
    // Kurdish (Sorani) and Yiddish: the two a hand-written language list
    // reliably forgets.
    ['ckb', 'rtl'],
    ['yi', 'rtl'],
    // Region subtags do not change the script.
    ['ar-EG', 'rtl'],
    ['de-CH', 'ltr'],
  ])('resolves %s to %s', (locale, expected) => {
    expect(textDirection(locale)).toBe(expected);
  });

  it('lets an explicit script subtag override the language default', () => {
    // Romanized Arabic reads left-to-right.
    expect(textDirection('ar-Latn')).toBe('ltr');
    // …and Latin-script languages written in an RTL script go the other way.
    expect(textDirection('en-Hebr')).toBe('rtl');
  });

  it('inverts: an RTL locale and an LTR locale do not agree', () => {
    // A hardcoded return value cannot pass this, whatever value it is.
    expect(textDirection('ar')).not.toBe(textDirection('en'));
  });

  it('falls back to ltr on an unparseable tag instead of throwing', () => {
    expect(() => textDirection('not a tag')).not.toThrow();
    expect(textDirection('not a tag')).toBe('ltr');
  });
});

describe('openGraphLocale', () => {
  it.each([
    ['en', 'en_US'],
    ['de', 'de_DE'],
    ['ar', 'ar_EG'],
    // An explicit region wins over the likely one.
    ['pt-BR', 'pt_BR'],
    ['de-CH', 'de_CH'],
  ])('resolves %s to %s', (locale, expected) => {
    expect(openGraphLocale(locale)).toBe(expected);
  });

  it('inverts: two locales do not share one og:locale', () => {
    expect(openGraphLocale('de')).not.toBe(openGraphLocale('en'));
  });

  it('falls back to the language when the tag parses but has no likely region', () => {
    // A DIFFERENT branch from the one below, and the one the file was missing:
    // `qqq` and `zxx` are well-formed, so nothing throws — CLDR simply has no
    // likely subtags for them and `maximize()` returns a region-less locale.
    // Over ten thousand of the 17,576 three-letter subtags land here, so this is
    // the ordinary shape of an unknown-but-valid tag, not an exotic one.
    expect(openGraphLocale('qqq')).toBe('qqq');
    expect(openGraphLocale('zxx')).toBe('zxx');
  });

  it('returns the tag unchanged when it does not parse', () => {
    expect(openGraphLocale('not a tag')).toBe('not a tag');
  });
});
