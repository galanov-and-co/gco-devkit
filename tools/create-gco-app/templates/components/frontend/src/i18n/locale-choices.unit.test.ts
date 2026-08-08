/**
 * What the language switcher offers.
 *
 * The pseudo-locale cases seed `en-XA` EXPLICITLY. That is the only way this
 * exclusion can be tested at all: `portfolio/rules/i18n.md` §1 keeps pseudo-locales
 * out of `i18n.locales`, so a project's declaration never contains one and an
 * assertion driven off it would pass against an empty filter and prove nothing.
 * The subject takes its locales as an argument precisely so a case can hand it
 * the input a real project never produces.
 */
import { describe, expect, it } from 'vitest';

import { isPseudoLocale, localeChoices, localeLabel } from './locale-choices.ts';

describe('isPseudoLocale', () => {
  it('recognizes the CLDR pseudo-locales', () => {
    expect(isPseudoLocale('en-XA')).toBe(true); // accented
    expect(isPseudoLocale('ar-XB')).toBe(true); // bidi
  });

  it('recognizes a pseudo-locale generated for another language', () => {
    // The rule is the private-use RANGE, not the two tags CLDR ships.
    expect(isPseudoLocale('de-XA')).toBe(true);
    expect(isPseudoLocale('fr-QM')).toBe(true);
    expect(isPseudoLocale('pt-AA')).toBe(true);
    expect(isPseudoLocale('es-ZZ')).toBe(true);
  });

  it('leaves real markets alone', () => {
    expect(isPseudoLocale('en')).toBe(false);
    expect(isPseudoLocale('de')).toBe(false);
    expect(isPseudoLocale('pt-BR')).toBe(false);
    expect(isPseudoLocale('de-CH')).toBe(false);
    // `QA` is Qatar and sits one letter outside the reserved `QM`–`QZ` run.
    expect(isPseudoLocale('ar-QA')).toBe(false);
  });

  it('treats an unparseable tag as a malformed tag, not a pseudo-locale', () => {
    expect(isPseudoLocale('not a tag')).toBe(false);
    expect(isPseudoLocale('')).toBe(false);
  });
});

describe('localeLabel', () => {
  it('names a language in itself, not in the current page language', () => {
    expect(localeLabel('de')).toBe('Deutsch');
    expect(localeLabel('fr')).toBe('français');
  });

  it('names a regional variant in itself', () => {
    expect(localeLabel('pt-BR')).toBe('português (Brasil)');
  });

  it('falls back to the tag when CLDR has no name for it', () => {
    expect(localeLabel('zz')).toBe('zz');
  });

  it('falls back to the tag when the tag does not parse', () => {
    expect(localeLabel('not a tag')).toBe('not a tag');
  });
});

describe('localeChoices', () => {
  it('offers every declared locale, in declaration order', () => {
    expect(localeChoices(['en', 'de', 'pt-BR'])).toEqual([
      { tag: 'en', label: 'English' },
      { tag: 'de', label: 'Deutsch' },
      { tag: 'pt-BR', label: 'português (Brasil)' },
    ]);
  });

  it('never offers a pseudo-locale', () => {
    // Seeded, not declared — see this file's header.
    expect(localeChoices(['en', 'en-XA', 'de']).map((choice) => choice.tag)).toEqual(['en', 'de']);
  });

  it('offers nothing when every locale is a pseudo-locale', () => {
    expect(localeChoices(['en-XA'])).toEqual([]);
  });
});
