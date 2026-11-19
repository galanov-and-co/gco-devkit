import { describe, expect, it } from 'vitest';

import { LANGUAGES, PSEUDO_LOCALES } from '../registry/languages.js';
import { I18nError } from '../shared/errors.js';
import { languageNames } from './language-names.js';
import { PSEUDO_SENTINEL, pseudoLocalize } from './pseudo.js';

const english = (code: string): string => LANGUAGES.find((language) => language.code === code)?.name ?? '';
const tiers = (max: number): string[] => LANGUAGES.filter((language) => language.tier <= max).map((language) => language.code);
const PSEUDO = PSEUDO_LOCALES.map((pseudo) => pseudo.code);

/** The page languages Node 26's ICU has no display names for, kmr read through ku (decision 64). */
const NO_DATA = ['ht', 'ny', 'pap', 'ss', 'ts', 've'];

describe('languageNames', () => {
  it('names every shipped language from CLDR on a page that has the data: de', () => {
    const { names, fallback } = languageNames('de', ['en', 'de', 'fr', 'zh-Hant', 'sr-Latn', 'pt-PT', 'kmr']);
    expect(names).toEqual({
      en: 'Englisch',
      de: 'Deutsch',
      fr: 'Französisch',
      'zh-Hant': 'Chinesisch (traditionell)',
      'sr-Latn': 'Serbisch (Lateinisch)',
      'pt-PT': 'Portugiesisch (Portugal)',
      kmr: 'Kurdisch',
    });
    expect(fallback).toEqual([]);
  });

  for (const page of NO_DATA) {
    it(`never labels English names as its own on ${page}, a page language without CLDR data: every name is the registry's English name, listed`, () => {
      const shipped = tiers(2);
      const { names, fallback } = languageNames(page, shipped);
      expect(names).toEqual(Object.fromEntries(shipped.map((code) => [code, english(code)])));
      expect(fallback).toEqual(shipped);
    });
  }

  it('falls back alone on a target CLDR lacks on a page that has the data: azb and skr at tiers 0–3 in English', () => {
    const { names, fallback } = languageNames('en', tiers(3));
    expect(fallback).toEqual(['azb', 'skr']);
    expect(names['azb']).toBe(english('azb'));
    expect(names['de']).toBe('German');
  });

  it('reads kmr through ku: a kmr page names from Kurmanji CLDR data, and a page names kmr as it names ku', () => {
    const page = languageNames('kmr', ['kmr', 'de', 'en']);
    expect(page).toEqual({ names: { kmr: 'kurdî (kurmancî)', de: 'almanî', en: 'îngilîzî' }, fallback: [] });
    const ja = new Intl.DisplayNames('ja', { type: 'language' }).of('ku');
    expect(languageNames('ja', ['kmr']).names['kmr']).toBe(ja);
  });

  for (const page of PSEUDO) {
    it(`pseudo-localizes the English names on ${page}, so the pseudo sweep finds no unlocalized name`, () => {
      const shipped = [...tiers(1), ...PSEUDO];
      const { names, fallback } = languageNames(page, shipped);
      for (const code of tiers(1)) expect(names[code]).toBe(pseudoLocalize(english(code), page as 'en-XA' | 'ar-XB'));
      for (const code of shipped) expect(names[code]?.startsWith(PSEUDO_SENTINEL)).toBe(true);
      expect(fallback).toEqual([]);
    });
  }

  it("names a shipped pseudo-locale on a real page: from CLDR where the page has data, else CLDR's English name, listed", () => {
    expect(languageNames('de', PSEUDO)).toEqual({
      names: { 'en-XA': 'Englisch (Pseudo-Akzente)', 'ar-XB': 'Arabisch (Pseudo-Bidi)' },
      fallback: [],
    });
    expect(languageNames('ht', PSEUDO)).toEqual({
      names: { 'en-XA': 'English (Pseudo-Accents)', 'ar-XB': 'Arabic (Pseudo-Bidi)' },
      fallback: PSEUDO,
    });
  });

  it('gives every shipped language a non-empty name on every page of every tier set, the list in shipped order', () => {
    const shipped = [...tiers(3), ...PSEUDO];
    for (const page of shipped) {
      const { names, fallback } = languageNames(page, shipped);
      expect(Object.keys(names)).toEqual(shipped);
      expect(Object.values(names).every((name) => name.trim().length > 0)).toBe(true);
      expect(fallback).toEqual(shipped.filter((code) => fallback.includes(code)));
    }
  });

  it('refuses a page or a shipped tag outside the registry, naming it', () => {
    expect(() => languageNames('xx', ['en'])).toThrow(I18nError);
    expect(() => languageNames('en', ['en', 'de-DE'])).toThrow(/"de-DE"/);
  });
});
