import { describe, expect, it } from 'vitest';

import { leanMatch } from '../picker/match.js';
import { LANGUAGES } from '../registry/languages.js';
import { match } from '../registry/match.js';
import { I18nError } from '../shared/errors.js';
import { SENTINEL_REGION, SENTINEL_SCRIPT, matchDomain, matchGrid, writeMatchTable } from './picker-table.js';

const TIER_0 = LANGUAGES.filter((language) => language.tier === 0).map((language) => language.code);
const TIERS_0_2 = LANGUAGES.filter((language) => language.tier <= 2).map((language) => language.code);
const table0 = writeMatchTable(TIER_0);
const table2 = writeMatchTable(TIERS_0_2);

describe('writeMatchTable', () => {
  it('opens with the declared tags in order, then one entry per language a request can reach', () => {
    const [declared, body] = table0.split('|');
    expect(declared?.split(',')).toEqual(TIER_0);
    const entries = body?.split(';') ?? [];
    // `de` is the declared index 1 and Latin by default; `deu` and `ger`, CLDR's synonyms, refer to it.
    expect(entries).toContain(`de${TIER_0.indexOf('de')}`);
    expect(entries).toContain('deu>de');
    expect(entries).toContain('ger>de');
    // `ht` reaches French only through its parent chain: a pass-2 value, -1 - index.
    expect(entries.find((entry) => entry.startsWith('ht'))).toMatch(new RegExp(`^ht${-1 - TIER_0.indexOf('fr')}`));
  });

  it('is the same string for the same set, so a committed table goes stale only when the registry moves', () => {
    expect(writeMatchTable(TIER_0)).toBe(table0);
  });

  it('refuses a pseudo-locale and a tag outside the registry, naming them', () => {
    expect(() => writeMatchTable(['en', 'en-XA'])).toThrow(I18nError);
    expect(() => writeMatchTable(['en', 'de-DE'])).toThrow(/"de-DE"/);
  });

  it('builds its grid from the data with both sentinels, which the data never names', () => {
    const domain = matchDomain();
    expect(domain.scripts.get('zh')).toContain('Hant');
    expect(domain.regions.get('pt')).toContain('AO');
    // An alias inherits its target's subtags: `chi` is Chinese.
    expect(domain.regions.get('chi')).toContain('TW');
    const grid = matchGrid(domain);
    expect(grid).toContain(`zh-${SENTINEL_SCRIPT}-${SENTINEL_REGION}`);
    expect(grid).toContain('zh-Hant-TW');
  });
});

describe('leanMatch', () => {
  const cases: [string[], string][] = [
    [['zh-HK'], 'zh-Hant'],
    [['zh-Hans-SG'], 'zh-Hans'],
    [['sr-Cyrl-RS'], 'sr'],
    [['no'], 'nb'],
    [['iw'], 'he'],
    [['tl'], 'fil'],
    [['ku'], 'kmr'],
    [['es-419'], 'es'],
    [['pt-AO'], 'pt-PT'],
    [['hi-Latn', 'fr'], 'fr'],
    [['ara'], 'ar'],
    [['EN-us'], 'en'],
    [[' de '], 'de'],
  ];
  for (const [requested, expected] of cases) {
    it(`takes ${JSON.stringify(requested)} to ${expected}, as match() does at tiers 0–2`, () => {
      expect(leanMatch(requested, table2)).toBe(expected);
      expect(match(requested, TIERS_0_2, { mode: 'production' })).toBe(expected);
    });
  }

  it('takes a pass-2 hit only when no request matched its own language: hi-Latn alone reaches en through en-IN', () => {
    expect(leanMatch(['hi-Latn'], writeMatchTable(['fr', 'en']))).toBe('en');
    expect(leanMatch(['hi-Latn', 'fr'], writeMatchTable(['fr', 'en']))).toBe('fr');
  });

  for (const requested of [['x-foo'], ['und'], [''], ['en_US', '*'], []]) {
    it(`returns nothing for ${JSON.stringify(requested)}, where match() falls back to en`, () => {
      expect(leanMatch(requested, table2)).toBeUndefined();
      expect(match(requested, TIERS_0_2, { mode: 'production' })).toBe('en');
    });
  }

  it('reads a request for a pseudo-locale as its language, as match() does in production', () => {
    expect(leanMatch(['ar-XB'], table0)).toBe('ar');
  });

  it('reads a script or region the data never names as the sentinel: cnr-US is Serbian in Cyrillic, as cnr-ZZ is', () => {
    const declared = LANGUAGES.filter((language) => language.tier <= 1).map((language) => language.code);
    const table = writeMatchTable(declared);
    for (const tag of ['cnr-US', 'cnr-999', 'cnr-ZZ', 'cnr-Qaaa-US', 'cnr-Latn-US', 'cnr-ME']) {
      expect([tag, leanMatch([tag], table) ?? 'en']).toEqual([tag, match([tag], declared, { mode: 'production' })]);
    }
    expect(leanMatch(['cnr-US'], table)).toBe('sr');
  });

  it('switches tables when a page passes another', () => {
    expect(leanMatch(['ha'], table0)).toBeUndefined();
    expect(leanMatch(['ha'], table2)).toBe('ha');
    expect(leanMatch(['ha'], table0)).toBeUndefined();
  });
});
