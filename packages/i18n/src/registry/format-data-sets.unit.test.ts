import { describe, expect, it } from 'vitest';

import { I18nError } from '../shared/errors.js';
import { formatDataLanguage, formatDataSets } from './format-data-sets.js';
import { LANGUAGES } from './languages.js';
import { ENGINES } from './sets.js';

describe('formatDataSets', () => {
  it('lists the sets whose resolved data the engine lacks', () => {
    expect(formatDataSets('hy', 'workerd')).toEqual(['number', 'date', 'relativeTime', 'list']);
    expect(formatDataSets('hy', 'node')).toEqual([]);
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
    expect(() => formatDataSets('xx', 'workerd')).toThrow('"xx" is not a registry language or pseudo-locale');
    expect(() => formatDataSets('hy-AM', 'workerd')).toThrow('"hy-AM"');
    expect(() => formatDataLanguage('ar-EG')).toThrow('"ar-EG" is not a registry language or pseudo-locale');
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

  it('gives workerd 113 files, 102 of them with dates', () => {
    const lists = LANGUAGES.map((l) => formatDataSets(l.code, 'workerd'));
    expect(lists.filter((sets) => sets.length > 0)).toHaveLength(113);
    expect(lists.filter((sets) => sets.includes('date'))).toHaveLength(102);
  });
});
