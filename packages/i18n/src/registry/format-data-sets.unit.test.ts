import { describe, expect, it } from 'vitest';

import { I18nError } from '../shared/errors.js';
import { LANGUAGE_ALIASES } from './data.generated.js';
import { formatDataLanguage, formatDataSets } from './format-data-sets.js';
import { LANGUAGES, getLanguage } from './languages.js';
import { match } from './match.js';
import { ENGINES } from './sets.js';

describe('formatDataSets', () => {
  it('lists the sets whose resolved data the engine lacks', () => {
    expect(formatDataSets('hy', 'workerd')).toEqual(['number', 'date', 'relativeTime', 'list']);
    expect(formatDataSets('hy', 'node')).toEqual(['date']);
    expect(formatDataSets('de', 'workerd')).toEqual([]);
  });

  it('reads the format_locale’s capabilities for a set CLDR lacks: new’s date resolves to ne, itself a gap', () => {
    expect(formatDataSets('new', 'workerd')).toContain('date');
    expect(formatDataSets('ne', 'workerd')).toContain('date');
  });

  it('lists nothing for a language whose every set resolves to a locale the engine prints (ace → id)', () => {
    expect(LANGUAGES.find((l) => l.code === 'ace')?.capabilities.workerd.date).toBe(false);
    expect(formatDataSets('ace', 'workerd')).toEqual([]);
  });

  it('lists every set whose format_locale is outside the registry, in every engine: ss → en-ZA, mni-Mtei → en-u-nu-mtei', () => {
    for (const engine of ENGINES) {
      expect(formatDataSets('ss', engine), engine).toEqual(['number', 'date', 'relativeTime', 'list']);
      expect(formatDataSets('mni-Mtei', engine), engine).toEqual(['number', 'date', 'relativeTime', 'list']);
    }
  });

  it('lists a pseudo tag’s own language’s sets, as the runtime resolves it: ar-XB as ar, en-XA as en (PD-108)', () => {
    expect(formatDataLanguage('ar-XB')).toBe('ar');
    expect(formatDataLanguage('en-XA')).toBe('en');
    expect(formatDataLanguage('hy')).toBe('hy');
    // ar-XB's text is English, but it formats as ar: ar's WebKit gaps, not en's none.
    expect(formatDataSets('ar', 'webkit')).toEqual(['date', 'list']);
    expect(formatDataSets('ar-XB', 'webkit')).toEqual(formatDataSets('ar', 'webkit'));
    expect(formatDataSets('en-XA', 'workerd')).toEqual(formatDataSets('en', 'workerd'));
    for (const engine of ENGINES) expect(formatDataSets('ar-XB', engine), engine).toEqual(formatDataSets('ar', engine));
  });

  it('throws I18nError naming a tag outside the registry', () => {
    expect(() => formatDataSets('xx', 'workerd')).toThrow(I18nError);
    expect(() => formatDataSets('xx', 'workerd')).toThrow('"xx" has no registry language, so it has no format data');
    expect(() => formatDataSets('hy-AM', 'workerd')).toThrow('"hy-AM"');
    expect(() => formatDataLanguage('ar-EG')).toThrow('"ar-EG" has no registry language');
    // Pseudo tags whose language the registry lacks: the message holds for them too.
    expect(() => formatDataLanguage('zh-XA')).toThrow('"zh-XA" has no registry language');
    expect(() => formatDataLanguage('xx-XA')).toThrow('"xx-XA" has no registry language');
  });

  it('tells a pseudo tag by its region, however it is spelt, and takes its own language (portfolio/rules/i18n.md §1)', () => {
    expect(formatDataLanguage('ar-Arab-XB')).toBe('ar');
    expect(formatDataLanguage('ar-XA')).toBe('ar');
    expect(formatDataLanguage('AR-xb')).toBe('ar');
    expect(formatDataLanguage('ara-XB')).toBe('ar');
    expect(formatDataLanguage(' ar-XB ')).toBe('ar');
    expect(formatDataLanguage('sh-XA')).toBe('sr-Latn');
    expect(formatDataSets('ar-Arab-XB', 'workerd')).toEqual(formatDataSets('ar', 'workerd'));
  });

  it('reads an alias value by its shape: a region in it is no script (prs, drw, tnf → fa; swc → sw; cnr → sr)', () => {
    expect(formatDataLanguage('prs-XA')).toBe('fa');
    expect(formatDataLanguage('drw-XB')).toBe('fa');
    expect(formatDataLanguage('tnf-XA')).toBe('fa');
    expect(formatDataLanguage('swc-XA')).toBe('sw');
    // cnr is sr-ME, but the pseudo tag's own region wins, so it reads as sr-XA: Cyrillic sr, as the matcher reads it.
    expect(formatDataLanguage('cnr-XA')).toBe('sr');
    expect(formatDataLanguage('prs-Arab-XA')).toBe('fa');
    expect(formatDataSets('prs-XA', 'workerd')).toEqual(formatDataSets('fa', 'workerd'));
  });

  it('agrees with the matcher on every alias with a pseudo region, or throws for a value outside the registry', () => {
    const codes = LANGUAGES.map((l) => l.code);
    for (const [from, to] of Object.entries(LANGUAGE_ALIASES)) {
      const tag = `${from}-XA`;
      if (getLanguage(to.split('-')[0] ?? to) === undefined) {
        // Not maximized, as format data never is: chi is zh, which the registry holds only as zh-Hans and zh-Hant.
        expect(() => formatDataLanguage(tag), from).toThrow(I18nError);
      } else {
        expect(formatDataLanguage(tag), from).toBe(match([tag], codes, { mode: 'production' }));
      }
    }
  });

  it('falls back to the bare language only when it is written in the tag’s script, as the matcher does', () => {
    expect(formatDataLanguage('sr-Latn-XA')).toBe('sr-Latn');
    expect(formatDataLanguage('sr-Cyrl-XB')).toBe('sr');
    // pa is Gurmukhi, and the matcher answers en for pa-Arab, so pa-Arab-XB has no registry language.
    expect(() => formatDataLanguage('pa-Arab-XB')).toThrow('"pa-Arab-XB" has no registry language');
  });

  it('gives workerd 109 files, 107 of them with dates', () => {
    const lists = LANGUAGES.map((l) => formatDataSets(l.code, 'workerd'));
    expect(lists.filter((sets) => sets.length > 0)).toHaveLength(109);
    expect(lists.filter((sets) => sets.includes('date'))).toHaveLength(107);
  });
});
