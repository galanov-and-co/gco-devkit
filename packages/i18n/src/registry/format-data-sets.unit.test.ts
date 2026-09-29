import { describe, expect, it } from 'vitest';

import { I18nError } from '../shared/errors.js';
import { formatDataSets } from './format-data-sets.js';
import { LANGUAGES } from './languages.js';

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

  it('lists a pseudo tag’s source’s sets', () => {
    expect(formatDataSets('en-XA', 'workerd')).toEqual([]);
    // ar-XB is English, mirrored: its source is en, which every engine prints, although ar has WebKit gaps.
    expect(formatDataSets('ar-XB', 'webkit')).toEqual([]);
    expect(formatDataSets('ar', 'webkit')).not.toEqual([]);
  });

  it('throws I18nError naming a tag outside the registry', () => {
    expect(() => formatDataSets('xx', 'workerd')).toThrow(I18nError);
    expect(() => formatDataSets('xx', 'workerd')).toThrow('"xx" is not a registry language or pseudo-locale');
    expect(() => formatDataSets('hy-AM', 'workerd')).toThrow('"hy-AM"');
  });

  it('gives workerd the 122 files step 4.6 counted, 107 of them with dates', () => {
    const lists = LANGUAGES.map((l) => formatDataSets(l.code, 'workerd'));
    expect(lists.filter((sets) => sets.length > 0)).toHaveLength(122);
    expect(lists.filter((sets) => sets.includes('date'))).toHaveLength(107);
  });
});
