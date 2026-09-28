import { describe, expect, it } from 'vitest';

import { I18nError } from '../shared/errors.js';
import { LANGUAGES, PSEUDO_LOCALES } from './languages.js';
import { match } from './match.js';
import type { Mode } from './match.js';
import { resolveSets } from './spec.js';

/** A product shipping every registry language, and the pseudo-locales outside production. */
const ALL = [...LANGUAGES.map((language) => language.code), ...PSEUDO_LOCALES.map((pseudo) => pseudo.code)];
const SMALL = ['en', 'de', 'pt-BR'];
const TIER_0 = LANGUAGES.filter((language) => language.tier === 0).map((language) => language.code);
/** What `resolveSets` ships a component at Tier 3, in the order it produces (registry order: `pt` before `pt-PT`). */
const SHIPPED = [
  ...(resolveSets({ i18n: { defaultLocale: 'en', maxTier: 3 }, components: [{ name: 'web', type: 'frontend' }] }, { mode: 'production' })
    .components['web']?.shipped ?? []),
];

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
  [['pt-AO'], SHIPPED, 'production', 'pt-PT', "CLDR's parent locale of pt-AO is pt-PT, though pt is declared first"],
  [['pt-MZ'], SHIPPED, 'production', 'pt-PT', 'likewise pt-MZ'],
  [['pt-CV'], SHIPPED, 'production', 'pt-PT', 'likewise pt-CV'],
  [['pt-CH'], SHIPPED, 'production', 'pt-PT', 'likewise pt-CH'],
  [['pt-LU'], SHIPPED, 'production', 'pt-PT', 'likewise pt-LU'],
  [['pt-TL'], SHIPPED, 'production', 'pt-PT', 'likewise pt-TL'],
  [['pt-AO'], ['en', 'pt-PT', 'pt'], 'production', 'pt-PT', 'and with pt-PT declared first'],
  [['pt-US'], SHIPPED, 'production', 'pt', 'no region match; pt-US has no parentLocales entry, so its CLDR parent is pt by truncation'],
  [['en-AU'], ['en', 'en-GB', 'en-001'], 'production', 'en-001', 'the parent en-001, not the first declared'],
  [['es-MX'], ['es', 'es-419'], 'production', 'es-419', 'the parent es-419'],
  [['zh-MO'], ['en', 'zh-Hant-TW', 'zh-Hant-HK'], 'production', 'zh-Hant-HK', 'zh-MO is zh-Hant-MO, whose parent is zh-Hant-HK'],
  // The parent chain: parentLocales where CLDR lists an entry, else truncation (UTS #35).
  [['pt-US'], ['pt-PT', 'pt'], 'production', 'pt', 'the truncation parent pt, though pt-PT is declared first'],
  [['fr-CH'], ['fr-CA', 'fr'], 'production', 'fr', 'likewise fr-CH takes fr over fr-CA'],
  [['es-GQ'], ['es-419', 'es'], 'production', 'es', 'es-GQ is not Latin American: es, not es-419'],
  [['de-CH'], ['de-AT', 'de'], 'production', 'de', 'de-CH takes de over de-AT'],
  [['it-CH'], ['it-SM', 'it'], 'production', 'it', 'it-CH takes it over it-SM'],
  [['en-DE'], ['en-GB', 'en-001'], 'production', 'en-001', 'en-DE → en-150 → en-001: the chain goes past its first entry'],
  [['en-DE'], ['en-GB', 'en'], 'production', 'en', 'and on to en by truncation'],
  [['pt-AO'], ['pt-BR', 'pt'], 'production', 'pt', 'pt-AO → pt-PT → pt, over the first declared pt-BR'],
  [['zh-MO'], ['zh-Hant-TW', 'zh-Hant'], 'production', 'zh-Hant', 'zh-Hant-MO → zh-Hant-HK → zh-Hant'],
  [['en-AU'], ['en-001', 'en-AU'], 'production', 'en-AU', 'the region match comes before the parent'],
  // A parent in another language, taken only when no same-language tag matches.
  [['hi-Latn'], ['en', 'hi', 'en-IN'], 'production', 'en-IN', "CLDR's parent of hi-Latn is en-IN; hi is Devanagari"],
  [['hi-Latn'], ['hi', 'en'], 'production', 'en', 'then en-001, then en'],
  [['hi-Latn', 'fr'], ['fr', 'en'], 'production', 'en', "hi-Latn's chain reaches en before the next preference is read"],
  [['hi'], ['en', 'hi', 'en-IN'], 'production', 'hi', 'plain hi is Devanagari and takes hi'],
  [['ht'], ['en', 'fr'], 'production', 'fr', "ht's CLDR parent is fr-HT, then fr"],
  [['nn'], ['en', 'nb'], 'production', 'en', "nn's CLDR parent is no, which is not nb"],
  // A request matched through the single-script rule takes the chain of the registry's script.
  [['az-RU'], ['az-TR', 'az'], 'production', 'az', 'az-RU is az-Cyrl-RU, matched as az-Latn-RU: az-Latn, then az'],
  [['ky-CN'], ['ky-KG', 'ky'], 'production', 'ky', 'ky-CN is ky-Arab-CN, matched as ky-Cyrl-CN: ky-Cyrl, then ky'],
  [['PT-br'], SMALL, 'production', 'pt-BR', 'casing is repaired and the declared spelling returned'],
  [['de-Latn-CH-1996'], SMALL, 'production', 'de', 'a variant is dropped'],
  [['de-DE-u-co-phonebk'], SMALL, 'production', 'de', 'an extension is dropped'],
  [['fr-CA', 'de-AT'], SMALL, 'production', 'de', 'preference order, not the first tag alone'],
  [['ja-JP', 'ko'], SMALL, 'production', 'en', 'nothing declared: en'],
  [[], SMALL, 'production', 'en', 'no preference: en'],
  [['not_a_locale', '*', 'english', 'de'], SMALL, 'production', 'de', 'malformed tags are skipped'],
  [['kmr'], ALL, 'production', 'kmr', 'a registry code is never aliased away (CLDR has kmr as ku)'],
  [['ku'], SHIPPED, 'production', 'kmr', "ku, the tag devices send for Kurmanji, is the reverse of CLDR's kmr → ku"],
  [['ku-TR'], SHIPPED, 'production', 'kmr', 'with its region'],
  [['ku-Latn-TR'], ALL, 'production', 'kmr', 'with its script and region'],
  [['ku-Arab'], ALL, 'production', 'en', 'an explicit other script is not kmr'],
  [['kmr-Arab'], ALL, 'production', 'en', "a declared code takes its registry script (Latn), though CLDR's likely subtags lack kmr"],
  [['bik'], ALL, 'production', 'bcl', "the reverse of CLDR's bcl → bik"],
  [['no'], SHIPPED, 'production', 'nb', 'no is served as nb (MACROLANGUAGE_CHOICES)'],
  [['no-NO'], SHIPPED, 'production', 'nb', 'with its region'],
  [['nn'], SHIPPED, 'production', 'nn', 'nn stays nn'],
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

  it("ships what the SHIPPED rows lean on: pt before pt-PT, and kmr, nb and nn", () => {
    expect(SHIPPED.indexOf('pt')).toBeGreaterThanOrEqual(0);
    expect(SHIPPED.indexOf('pt')).toBeLessThan(SHIPPED.indexOf('pt-PT'));
    for (const code of ['kmr', 'nb', 'nn']) expect(SHIPPED).toContain(code);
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
