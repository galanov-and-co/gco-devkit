/**
 * What the language switcher offers.
 *
 * The pseudo-locale cases seed their tags EXPLICITLY rather than reading the
 * project's declaration. `portfolio/rules/i18n.md` §1 permits at most ONE declared
 * pseudo-locale, and permits a project to declare none — so an assertion driven
 * off the declaration would prove nothing on a project that declares none, and
 * would exercise a single tag on one that does. The subject takes its locales as
 * an argument precisely so a case can hand it inputs no single project produces:
 * several pseudo-locales at once, and the pseudo-locales of other languages.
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
    expect(localeLabel('fr')).toBe('Français');
  });

  it('names a script variant in itself', () => {
    expect(localeLabel('zh-Hant')).toBe('繁體中文');
  });

  it('falls back to the tag when the registry does not list it', () => {
    expect(localeLabel('zz')).toBe('zz');
    expect(localeLabel('pt-BR')).toBe('pt-BR');
  });

  it('falls back to the tag when the tag does not parse', () => {
    expect(localeLabel('not a tag')).toBe('not a tag');
  });
});

describe('localeChoices', () => {
  it('offers every user-facing declared locale, in declaration order', () => {
    expect(localeChoices(['en', 'de', 'pt'])).toEqual([
      { tag: 'en', label: 'English' },
      { tag: 'de', label: 'Deutsch' },
      { tag: 'pt', label: 'Português' },
    ]);
  });

  it('never offers a pseudo-locale', () => {
    // The declared list may carry one (§1); the switcher's list never does.
    expect(localeChoices(['en', 'en-XA', 'de']).map((choice) => choice.tag)).toEqual(['en', 'de']);
  });

  it('offers nothing when every locale is a pseudo-locale', () => {
    expect(localeChoices(['en-XA'])).toEqual([]);
  });
});
