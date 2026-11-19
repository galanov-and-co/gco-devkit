import { describe, expect, it } from 'vitest';

import { I18nError } from '../shared/errors.js';
import { LANGUAGE_ALIASES } from './data.generated.js';
import { LANGUAGES, PSEUDO_LOCALES, getPseudoLocale } from './languages.js';
import { isPseudoRequest, match } from './match.js';
import type { Mode } from './match.js';
import { isPseudoLocale } from './mode.js';
import { resolveSets } from './spec.js';
import { parseSubtags } from './subtags.js';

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
  // PD-133 excluded pa-Arab: the registry holds pa in Gurmukhi alone, and step 1 gives that script before CLDR's
  // likely pa-Arab-PK is read, as kk-AF is kk-Cyrl-AF.
  [['pa-PK'], ALL, 'production', 'pa', 'pa-PK is pa-Guru-PK: the registry script'],
  [['pa-IN'], ALL, 'production', 'pa', 'pa-IN is pa-Guru-IN'],
  [['pa'], ALL, 'production', 'pa', 'bare pa is Gurmukhi'],
  [['pa-Arab-PK'], ['en', 'pa'], 'production', 'en', 'never Gurmukhi for an explicit Shahmukhi request'],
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
  // An alias value's second subtag is read by its shape: prs (Dari), drw and tnf are fa-AF, cnr is sr-ME, swc is sw-CD.
  [['prs'], ALL, 'production', 'fa', 'prs is fa-AF: AF is a region, not a script'],
  [['prs'], ['en', 'fa'], 'production', 'fa', 'so an Accept-Language: prs visitor gets a declared fa'],
  [['prs-IR'], ['en', 'fa'], 'production', 'fa', "the tag's own region wins over the alias value's"],
  [['prs-XA'], ALL, 'production', 'fa', 'a pseudo region on an aliased tag reads as its language in production'],
  [['drw'], ALL, 'production', 'fa', 'drw is fa-AF'],
  [['tnf'], ALL, 'production', 'fa', 'tnf is fa-AF'],
  [['cnr'], ALL, 'production', 'sr-Latn', 'cnr is sr-ME, which CLDR writes in Latin (sr-Latn-ME)'],
  [['swc'], ALL, 'production', 'sw', 'swc is sw-CD'],
  // Step 0: a script-less tag of a single-script registry language takes that script (decisions.md PD-75).
  [['mni'], ALL, 'production', 'mni-Mtei', 'a script-less request takes the only registry script'],
  [['mni'], ['en', 'mni-Beng'], 'production', 'en', 'step 1 has no any-script fallback: Meitei is not Bengali'],
  [['az'], ['az-Arab', 'en'], 'production', 'en', 'az is az-Latn; step 1 never takes a foreign script'],
  [['az', 'en'], ['en', 'az-Arab'], 'production', 'en', 'so the next preference is read'],
  [['kk'], ['kk-Arab', 'en'], 'production', 'en', 'kk is kk-Cyrl'],
  [['sd'], ['sd-Deva', 'en'], 'production', 'en', 'sd is sd-Arab'],
  [['az-Latn'], ['az-Arab', 'en'], 'production', 'en', 'as for an explicit Latin request'],
  [['az-AZ'], ['az-Cyrl'], 'production', 'en', 'az-AZ is az-Latn-AZ, not Cyrillic'],
  [['az-RU'], ['az-Arab'], 'production', 'en', 'az-RU is az-Latn-RU, not Arabic'],
  [['ky'], ['ky-Arab'], 'production', 'en', 'ky is ky-Cyrl'],
  [['ha'], ['ha-Arab'], 'production', 'en', 'ha is ha-Latn'],
  [['ms'], ['ms-Arab'], 'production', 'en', 'ms is ms-Latn'],
  [['kk-CN'], ['kk-CN'], 'production', 'kk-CN', 'both sides take the registry script, so a spelling matches itself'],
  [['kk-AF'], ['kk-IR', 'kk-CN'], 'production', 'kk-IR', 'kk-AF is kk-Cyrl-AF, not likely kk-Arab-AF: declared order'],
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
  [['pt-AO'], ['pt-BR', 'pt'], 'production', 'pt-BR', 'pt-AO → pt-PT → pt; pt-BR is pt and declared first'],
  [['zh-MO'], ['zh-Hant-TW', 'zh-Hant'], 'production', 'zh-Hant-TW', 'zh-Hant-MO → zh-Hant-HK → zh-Hant, which is zh-Hant-TW'],
  // Step 0: the chain is compared as locales, never spellings (decisions.md PD-75).
  [['zh-MO'], ['zh-TW', 'zh-HK'], 'production', 'zh-HK', 'zh-HK is zh-Hant-HK, the parent of zh-Hant-MO'],
  [['pt-US'], ['pt-PT', 'pt-BR'], 'production', 'pt-BR', 'pt-BR is pt, the truncation parent of pt-US'],
  [['fr-CH'], ['fr-CA', 'fr-FR'], 'production', 'fr-FR', 'fr-FR is fr'],
  [['de-CH'], ['de-AT', 'de-DE'], 'production', 'de-DE', 'de-DE is de'],
  [['hi-Latn'], ['en-GB', 'en-US'], 'production', 'en-US', 'en-US is en, at the end of en-IN → en-001 → en'],
  [['zh-MO'], ['zh-Hant-TW', 'zh-Hant-HK'], 'production', 'zh-Hant-HK', 'the same locales spelled as the chain spells them'],
  [['it-CH'], ['it-SM', 'it-IT'], 'production', 'it-IT', 'it-IT is it'],
  [['es-GQ'], ['es-419', 'es-ES'], 'production', 'es-ES', 'es-ES is es'],
  [['nl-SR'], ['nl-BE', 'nl-NL'], 'production', 'nl-NL', 'nl-NL is nl'],
  [['sv-AX'], ['sv-FI', 'sv-SE'], 'production', 'sv-SE', 'sv-SE is sv'],
  [['ca-IT'], ['ca-AD', 'ca-ES'], 'production', 'ca-ES', 'ca-ES is ca'],
  [['pt-AO'], ['pt-BR', 'pt-Latn-PT'], 'production', 'pt-Latn-PT', 'pt-Latn-PT is pt-PT, the parent of pt-AO'],
  [['es-MX'], ['es-ES', 'es-Latn-419'], 'production', 'es-Latn-419', 'es-Latn-419 is es-419, the parent of es-MX'],
  [['en-AU'], ['en-001', 'en-AU'], 'production', 'en-AU', 'the region match comes before the parent'],
  // Step 2: a parent in another language, taken only when step 1 found nothing for every request.
  [['hi-Latn'], ['en', 'hi', 'en-IN'], 'production', 'en-IN', "CLDR's parent of hi-Latn is en-IN; hi is Devanagari"],
  [['hi-Latn'], ['hi', 'en'], 'production', 'en', 'then en-001, then en'],
  [['hi-Latn', 'fr'], ['fr', 'en'], 'production', 'fr', "step 1 takes fr before step 2 follows hi-Latn's chain to en"],
  [['hi-Latn', 'hi'], ['hi', 'en'], 'production', 'hi', 'a stated preference beats an inferred parent'],
  [['ht', 'es'], ['es', 'fr'], 'production', 'es', 'likewise es over ht → fr'],
  [['hi-Latn', 'ht'], ['en', 'fr'], 'production', 'en', 'step 2 walks the requests in order: hi-Latn → en first'],
  [['ht', 'hi-Latn'], ['en', 'fr'], 'production', 'fr', 'and ht → fr first when ht comes first'],
  [['hi-Latn', 'en-GB'], ['en-IN', 'en-GB'], 'production', 'en-GB', 'and en-GB over hi-Latn → en-IN'],
  [['hi'], ['en', 'hi', 'en-IN'], 'production', 'hi', 'plain hi is Devanagari and takes hi'],
  [['ht'], ['en', 'fr'], 'production', 'fr', "ht's CLDR parent is fr-HT, then fr"],
  [['nn'], ['en', 'nb'], 'production', 'nb', "nn's CLDR parent no is nb after step 0's alias"],
  [['nn'], ['en', 'no'], 'production', 'no', 'and a declared no is nb too'],
  [['nn-NO'], ['en', 'no'], 'production', 'no', 'with its region'],
  [['nb'], ['en', 'no'], 'production', 'no', 'nb takes a declared no in step 1'],
  [['nn', 'en'], ['en', 'nb'], 'production', 'en', 'a stated en beats the inferred nb'],
  // Step 0's registry script holds along the chain.
  [['az-RU'], ['az-TR', 'az'], 'production', 'az', 'az-RU is az-Latn-RU (likely az-Cyrl-RU): az-Latn, then az'],
  [['ky-CN'], ['ky-KG', 'ky'], 'production', 'ky-KG', 'ky-CN is ky-Cyrl-CN (likely ky-Arab-CN): ky-Cyrl is ky-KG'],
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
  [['kmr-Arab'], ALL, 'production', 'en', "kmr-Arab is kmr-Arab-IQ, never the registry's Latin kmr"],
  [['bik'], ALL, 'production', 'bcl', "the reverse of CLDR's bcl → bik"],
  // A reversed alias keeps the likely subtags CLDR files under its source: kmr is ku's ku-Latn-TR.
  [['kmr'], ['kmr-DE', 'kmr-TR'], 'production', 'kmr-TR', 'kmr is kmr-Latn-TR (CLDR files it as ku)'],
  [['ku'], ['ku-DE', 'ku-TR'], 'production', 'ku-TR', 'ku is kmr-Latn-TR, and a declared ku-TR is kmr-TR'],
  [['bik'], ['bcl-US', 'bcl-PH'], 'production', 'bcl-PH', 'bik is bcl-Latn-PH (CLDR files it as bik)'],
  [['chm'], ['mhr-KZ', 'mhr-RU'], 'production', 'mhr-RU', 'chm is mhr-Cyrl-RU (CLDR files it as chm)'],
  [['kmr-DE'], ['kmr-TR', 'kmr'], 'production', 'kmr-TR', 'a declared kmr is kmr-TR, one locale: declared order'],
  [['ku-Arab'], ['ku-Arab-IR', 'ku-Arab-IQ'], 'production', 'ku-Arab-IQ', 'ku-Arab is kmr-Arab-IQ (CLDR: ku-Arab)'],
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

  it('reads the declared set again when its tags or the mode change, the same array mutated included', () => {
    const declared = ['en', 'de'];
    expect(match(['de-AT'], declared, { mode: 'production' })).toBe('de');
    declared[1] = 'fr';
    expect(match(['de-AT'], declared, { mode: 'production' })).toBe('en');
    declared.push('ar-XB');
    expect(match(['ar-XB'], declared, { mode: 'staging' })).toBe('ar-XB');
    expect(match(['ar-XB'], declared, { mode: 'production' })).toBe('en');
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

const PSEUDO_SPELLINGS: readonly (readonly [label: string, tag: string])[] = [
  ['another case', 'AR-xb'],
  ['padding the matcher trims', ' ar-XB '],
  ['a tab and a line feed', '\tar-XB\n'],
  ['a no-break space', ' ar-XB'],
  ['a byte order mark', '﻿ar-XB'],
  ['a script', 'ar-Arab-XB'],
  ['a script in another case', 'EN-latn-xa'],
  ['a Unicode extension', 'ar-XB-u-nu-latn'],
  ['a variant', 'ar-XB-fonipa'],
  ['a private-use tail', 'en-XA-x-test'],
  ['an aliased language', 'ara-XB'],
  ['a pseudo region on another language', 'fr-XA'],
  ['the other pseudo region', 'en-XB'],
];

const NOT_PSEUDO: readonly (readonly [label: string, tag: string])[] = [
  ['a bare language', 'ar'],
  ['a real region', 'ar-EG'],
  ['a script alone', 'ar-Arab'],
  ['an extension alone', 'ar-u-nu-latn'],
  ['a language subtag spelt like a pseudo region', 'xa-US'],
  ['a private-use subtag spelt like one, which is no region', 'ar-x-xb'],
  ['an underscore, which the matcher skips', 'ar_XB'],
  ['quotes, which the matcher skips', '"ar-XB"'],
  ['a zero-width space, which the matcher skips', '​ar-XB'],
  ['two regions, which the matcher skips', 'ar-XB-XA'],
  ['the wildcard', '*'],
  ['nothing', ''],
];

describe('language aliases', () => {
  const ALIASES = Object.entries(LANGUAGE_ALIASES);

  it('has every alias value well formed, a script only in script shape and never a pseudo region', () => {
    expect(ALIASES.length).toBeGreaterThan(200);
    for (const [from, to] of ALIASES) {
      const value = parseSubtags(to);
      expect(value, `${from} → ${to}`).toBeDefined();
      expect(isPseudoLocale(to), `${from} → ${to}`).toBe(false);
    }
    // The values that carry more than a language, as of the registry's CLDR: two scripts and five regions.
    const longer = ALIASES.filter(([, to]) => to.includes('-')).map(([from, to]) => [from, parseSubtags(to)]);
    expect(Object.fromEntries(longer)).toEqual({
      cnr: { language: 'sr', script: undefined, region: 'ME' },
      drw: { language: 'fa', script: undefined, region: 'AF' },
      hbs: { language: 'sr', script: 'Latn', region: undefined },
      prs: { language: 'fa', script: undefined, region: 'AF' },
      sh: { language: 'sr', script: 'Latn', region: undefined },
      swc: { language: 'sw', script: undefined, region: 'CD' },
      tnf: { language: 'fa', script: undefined, region: 'AF' },
    });
  });

  it.each(ALIASES)('resolves a request for %s exactly as one for its value %s, the tag’s own region first', (from, to) => {
    expect(match([from], ALL, { mode: 'production' })).toBe(match([to], ALL, { mode: 'production' }));
    // A region on the tag replaces the value's: cnr-XA is sr-XA, not sr-ME.
    const { language, script } = parseSubtags(to) ?? { language: to, script: undefined };
    const ownRegion = [language, script, 'XA'].filter((part) => part !== undefined).join('-');
    expect(match([`${from}-XA`], ALL, { mode: 'production' })).toBe(match([ownRegion], ALL, { mode: 'production' }));
  });
});

describe('isPseudoRequest', () => {
  it('holds for every registry pseudo-locale', () => {
    expect(PSEUDO_LOCALES.length).toBeGreaterThan(0);
    for (const pseudo of PSEUDO_LOCALES) expect(isPseudoRequest(pseudo.code), pseudo.code).toBe(true);
  });

  it.each(PSEUDO_SPELLINGS)('holds for a pseudo region spelt with %s: %j', (_label, tag) => {
    // The matcher reads every one of these as its language (`ar-Arab-XB` takes `ar`), so a caller comparing strings
    // let them through.
    expect(isPseudoRequest(tag)).toBe(true);
  });

  it.each(NOT_PSEUDO)('does not hold for %s: %j', (_label, tag) => {
    expect(isPseudoRequest(tag)).toBe(false);
  });

  it('is false exactly where the matcher skips the tag or reads a real locale', () => {
    // The two halves of the rule agree: whatever `isPseudoRequest` lets through and the matcher takes to `ar` has no
    // pseudo region.
    for (const tag of ['ar', 'ar-EG', 'ar-Arab', 'ar-u-nu-latn', 'ar-x-xb']) {
      expect(match([tag], ['en', 'ar'], { mode: 'production' }), tag).toBe('ar');
    }
    for (const tag of ['ar_XB', '"ar-XB"', '​ar-XB', 'ar-XB-XA', '*', '']) {
      expect(match([tag], ['en', 'ar'], { mode: 'production' }), tag).toBe('en');
    }
  });
});

describe('isPseudoLocale and getPseudoLocale', () => {
  // portfolio/rules/i18n.md §1: a pseudo-locale is told by its region subtag, as isPseudoRequest tells it, never by
  // string equality with `en-XA` or `ar-XB`.
  it.each(PSEUDO_SPELLINGS)('agree with isPseudoRequest for a pseudo region spelt with %s: %j', (_label, tag) => {
    expect(isPseudoLocale(tag)).toBe(true);
    const region = tag.trim().split('-').find((subtag, i) => i > 0 && /^[A-Za-z]{2}$/.test(subtag))?.toUpperCase();
    expect(getPseudoLocale(tag)?.code).toBe(PSEUDO_LOCALES.find((pseudo) => pseudo.code.endsWith(`-${region}`))?.code);
  });

  it.each(NOT_PSEUDO)('agree with isPseudoRequest for %s: %j', (_label, tag) => {
    expect(isPseudoLocale(tag)).toBe(false);
    expect(getPseudoLocale(tag)).toBeUndefined();
  });

  it('give each registry pseudo-locale its own row (control)', () => {
    for (const pseudo of PSEUDO_LOCALES) {
      expect(isPseudoLocale(pseudo.code), pseudo.code).toBe(true);
      expect(getPseudoLocale(pseudo.code), pseudo.code).toBe(pseudo);
    }
  });
});
