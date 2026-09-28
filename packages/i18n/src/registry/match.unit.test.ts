import { describe, expect, it } from 'vitest';

import { I18nError } from '../shared/errors.js';
import { LANGUAGES, PSEUDO_LOCALES } from './languages.js';
import { match } from './match.js';
import type { Mode } from './match.js';

/** A product shipping every registry language, and the pseudo-locales outside production. */
const ALL = [...LANGUAGES.map((language) => language.code), ...PSEUDO_LOCALES.map((pseudo) => pseudo.code)];
const SMALL = ['en', 'de', 'pt-BR'];
const TIER_0 = LANGUAGES.filter((language) => language.tier === 0).map((language) => language.code);

type Row = readonly [requested: readonly string[], declared: readonly string[], mode: Mode, expected: string, why: string];

const TABLE: readonly Row[] = [
  // Script from likely subtags.
  [['zh-TW'], ALL, 'production', 'zh-Hant', 'zh-TW is zh-Hant-TW'],
  [['zh-HK'], ALL, 'production', 'zh-Hant', 'zh-HK is zh-Hant-HK'],
  [['zh-CN'], ALL, 'production', 'zh-Hans', 'zh-CN is zh-Hans-CN'],
  [['zh'], ALL, 'production', 'zh-Hans', 'bare zh is zh-Hans-CN'],
  [['zh-SG'], ALL, 'production', 'zh-Hans', 'zh-SG is zh-Hans-SG'],
  [['zh-Hant-CN'], ALL, 'production', 'zh-Hant', 'an explicit script wins over the region'],
  [['zh-TW'], ['en', 'zh-Hans'], 'production', 'en', 'never Simplified for a Traditional request'],
  [['pa-PK'], ALL, 'production', 'pa-Arab', 'pa-PK is pa-Arab-PK'],
  [['pa-IN'], ALL, 'production', 'pa', 'pa-IN is pa-Guru-IN'],
  [['pa'], ALL, 'production', 'pa', 'bare pa is Gurmukhi'],
  [['pa-PK'], ['en', 'pa'], 'production', 'en', 'never Gurmukhi for a Shahmukhi request'],
  [['sr'], ALL, 'production', 'sr', 'bare sr is sr-Cyrl-RS'],
  [['sr-RS'], ALL, 'production', 'sr', 'sr-RS is Cyrillic'],
  [['sr-ME'], ALL, 'production', 'sr-Latn', 'sr-ME is sr-Latn-ME'],
  [['sr-Latn'], ALL, 'production', 'sr-Latn', 'explicit Latin'],
  [['sr'], ['en', 'sr-Latn'], 'production', 'en', 'sr is in two registry scripts, so strict'],
  [['uz'], ALL, 'production', 'uz', 'bare uz is Latin'],
  [['uz-Cyrl'], ALL, 'production', 'uz-Cyrl', 'explicit Cyrillic'],
  [['yue'], ALL, 'production', 'yue-Hant', 'yue is yue-Hant-HK'],
  // Aliases.
  [['iw'], ALL, 'production', 'he', 'iw is he'],
  [['iw-IL'], ALL, 'production', 'he', 'an alias keeps its region'],
  [['tl'], ALL, 'production', 'fil', 'tl is fil'],
  [['sh'], ALL, 'production', 'sr-Latn', 'sh is sr-Latn'],
  [['mo'], ALL, 'production', 'ro', 'mo is ro'],
  [['in'], ALL, 'production', 'id', 'in is id'],
  [['deu'], SMALL, 'production', 'de', 'an overlong code is its two-letter code'],
  [['cmn-TW'], ALL, 'production', 'zh-Hant', 'cmn is zh'],
  // mni: the only registry script of the language (decisions.md, this phase's ruling).
  [['mni'], ALL, 'production', 'mni-Mtei', 'a script-less request takes the only registry script'],
  [['mni-IN'], ALL, 'production', 'mni-Mtei', 'with a region too'],
  [['mni-Mtei'], ALL, 'production', 'mni-Mtei', 'explicit Meitei'],
  [['mni-Beng'], ALL, 'production', 'en', 'an explicit other script is not Meitei'],
  // Regions, casing, order.
  [['de-CH'], SMALL, 'production', 'de', 'a region falls back to its language'],
  [['pt'], SMALL, 'production', 'pt-BR', 'a language takes its regional declaration'],
  [['pt-PT'], ALL, 'production', 'pt-PT', 'a matching region wins among same-script declarations'],
  [['pt-BR'], ALL, 'production', 'pt', 'pt is pt-Latn-BR'],
  [['pt-AO'], ['en', 'pt-PT', 'pt'], 'production', 'pt-PT', 'no region match: the first declared'],
  [['PT-br'], SMALL, 'production', 'pt-BR', 'casing is repaired and the declared spelling returned'],
  [['de-Latn-CH-1996'], SMALL, 'production', 'de', 'a variant is dropped'],
  [['de-DE-u-co-phonebk'], SMALL, 'production', 'de', 'an extension is dropped'],
  [['fr-CA', 'de-AT'], SMALL, 'production', 'de', 'preference order, not the first tag alone'],
  [['ja-JP', 'ko'], SMALL, 'production', 'en', 'nothing declared: en'],
  [[], SMALL, 'production', 'en', 'no preference: en'],
  [['not_a_locale', '*', 'english', 'de'], SMALL, 'production', 'de', 'malformed tags are skipped'],
  [['kmr'], ALL, 'production', 'kmr', 'a registry code is never aliased away (CLDR has kmr as ku)'],
  // Pseudo-locales.
  [['en-XA'], ALL, 'production', 'en', 'production drops en-XA; the request matches like any en tag'],
  [['en-XA'], ALL, 'staging', 'en-XA', 'staging serves en-XA to an exact request'],
  [['en-XA'], ALL, 'development', 'en-XA', 'development likewise'],
  [['ar-XB'], ALL, 'production', 'ar', 'production drops ar-XB; the request matches ar'],
  [['ar-XB'], ALL, 'staging', 'ar-XB', 'staging serves ar-XB'],
  [['en-xa'], ALL, 'staging', 'en-XA', 'pseudo casing is repaired'],
  [['en'], ALL, 'staging', 'en', 'a plain en never takes the pseudo-locale'],
  [['en-US'], ALL, 'staging', 'en', 'nor en-US'],
  [['ar'], ALL, 'staging', 'ar', 'nor ar takes ar-XB'],
  [['en-XA'], TIER_0, 'staging', 'en', 'an undeclared pseudo-locale is not served'],
];

describe('match', () => {
  it('has a table of at least 40 pairs', () => {
    expect(TABLE.length).toBeGreaterThanOrEqual(40);
  });

  it.each(TABLE)('%j in %s (%s) → %s: %s', (requested, declared, mode, expected) => {
    expect(match(requested, declared, { mode })).toBe(expected);
  });

  it('refuses an unknown mode rather than reading it as not production', () => {
    expect(() => match(['en-XA'], ALL, { mode: 'prod' as Mode })).toThrow(I18nError);
  });

  it('never returns a pseudo-locale in production, whatever is requested', () => {
    for (const pseudo of PSEUDO_LOCALES) {
      expect(match([pseudo.code, pseudo.code.toLowerCase()], ALL, { mode: 'production' })).not.toBe(pseudo.code);
    }
  });
});
