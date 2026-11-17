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
 * The same holds for `openGraphLocale`, which derives the territory rather than hardcoding `'en_US'`.
 */
import { describe, expect, it } from 'vitest';

import { localeScript, openGraphLocale, textDirection } from './document-locale.ts';

/**
 * ONE ROW PER ENTRY IN `RTL_SCRIPTS`. Do not add an entry there without adding
 * a locale here that reaches it.
 *
 * Exercising `Arab` and `Hebr` only leaves ten of the twelve entries asserted
 * by nothing at all: with that coverage, deleting `'Thaa'` from the set was
 * measured to leave all 64 tests across this file and `snapshot.test.ts` green,
 * while a scaffold declaring `dv` shipped `dir="ltr"` on every page.
 *
 * The drift guard in `snapshot.test.ts` cannot catch that and is not supposed
 * to: it holds the two lists EQUAL TO EACH OTHER, so a symmetrical deletion is
 * invisible to it by construction. A mirror-equality check is only as good as
 * the assertions underneath it, and these rows are those assertions.
 */
describe('textDirection', () => {
  it.each([
    ['en', 'ltr'],
    ['de', 'ltr'],
    ['pt-BR', 'ltr'],
    ['ja', 'ltr'],
    ['ru', 'ltr'],
    // The pseudo-locale is accented Latin, never RTL.
    ['en-XA', 'ltr'],
    // ── Arab, Hebr: reached from a bare language subtag. ──────────────────
    ['ar', 'rtl'],
    ['he', 'rtl'],
    ['fa', 'rtl'],
    ['ur', 'rtl'],
    // Kurdish (Sorani) and Yiddish: the two a hand-written language list
    // reliably forgets.
    ['ckb', 'rtl'],
    ['yi', 'rtl'],
    // ── One locale per remaining script, so no entry is unasserted. ───────
    ['dv', 'rtl'], // Thaa — Dhivehi
    ['nqo', 'rtl'], // Nkoo — N'Ko
    ['rhg', 'rtl'], // Rohg — Hanifi Rohingya
    ['sam', 'rtl'], // Samr — Samaritan Aramaic
    ['aii', 'rtl'], // Syrc — Assyrian Neo-Aramaic
    ['mid', 'rtl'], // Mand — Mandaic
    // ── The four reachable only through an explicit script subtag. ────────
    // `ff`, `men` and `ku` all maximize to a Latin or Arabic script on their
    // own; the script subtag is what carries these, and `maximize()` keeps it.
    ['ff-Adlm', 'rtl'], // Adlm — Adlam, for Fulani
    ['men-Mend', 'rtl'], // Mend — Mende Kikakui
    ['ku-Yezi', 'rtl'], // Yezi — Yezidi, for Kurdish
    ['ur-Aran', 'rtl'], // Aran — Nastaliq; see below, this one is not free
    // Region subtags do not change the script.
    ['ar-EG', 'rtl'],
    ['de-CH', 'ltr'],
  ])('resolves %s to %s', (locale, expected) => {
    expect(textDirection(locale)).toBe(expected);
  });

  it('keeps Nastaliq right-to-left, the entry ICU disagrees with', () => {
    // Measured, and recorded here rather than asserted: `getTextInfo()` returns
    // `'ltr'` for every `Aran` form. That is a wrong ANSWER, not a throw — so
    // swapping this module wholesale to that API would flip Urdu-in-Nastaliq to
    // left-to-right with nothing anywhere going red. Asserting it would mean
    // casting past the shared tsconfig's lib and coupling the suite to the
    // runtime's ICU data, which is the coupling this module exists to avoid.
    expect(textDirection('ur-Aran')).toBe('rtl');
    expect(localeScript('ur-Aran')).toBe('Aran');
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

describe('localeScript', () => {
  it.each([
    // Registry codes: the registry's `script`.
    ['ar', 'Arab'],
    ['zh-Hant', 'Hant'],
    ['ja', 'Jpan'],
    // Tags the registry does not list: CLDR's likely subtags, own script kept.
    ['ar-EG', 'Arab'],
    ['ar-Latn', 'Latn'],
    ['rhg', 'Rohg'],
  ])('resolves %s to %s', (locale, expected) => {
    expect(localeScript(locale)).toBe(expected);
  });

  it('answers undefined for an unparseable tag instead of throwing', () => {
    expect(localeScript('not a tag')).toBeUndefined();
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
