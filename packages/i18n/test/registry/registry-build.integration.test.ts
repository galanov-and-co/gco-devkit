/**
 * The generator's alias, likely-subtag and parent-locale tables, against CLDR 48 and fixtures it does not contain, and
 * its plural locales and date calendars, against CLDR 48 and 49.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { readRegistrySource } from '../../scripts/registry/source.ts';
import {
  CLDR_RELEASES,
  REGISTRY_YAML,
  dateCalendarLocales,
  dateCalendarRegions,
  dateCalendars,
  dateCalendarsOf,
  pluralLocales,
  pluralSignature,
  readCldrCore,
  readCldrCores,
  readPluralClaims,
  registryAliases,
  registryLikelySubtags,
  registryParentLocales,
} from '../../scripts/registry-build.ts';
import type { CldrCore } from '../../scripts/registry-build.ts';
import { resolveFormatLocale } from '../../src/registry/format-locale.js';
import { DATE_CALENDAR_LOCALES, DATE_CALENDAR_REGIONS, DATE_CALENDARS, PLURAL_LOCALES } from '../../src/registry/format.generated.js';
import { ENGINES } from '../../src/registry/sets.js';
import { PLURAL_EXCEPTIONS } from './plural-exceptions.ts';

const source = readRegistrySource(readFileSync(REGISTRY_YAML, 'utf8'));
const core = readCldrCore();
/** Every release the plural locales are derived against (decision 81): CLDR 48, then 49. */
const cores = readCldrCores();
/** A code's plural signature under each of `cores`, as one string. */
const signatures = (code: string): string => cores.map((c) => pluralSignature(code, c)).join(' | ');

/** CLDR 48 with its language aliases replaced by `languageAliases`. */
const withAliases = (languageAliases: Record<string, string>): CldrCore => ({ ...core, languageAliases });

describe('registryAliases refuses two entries for one key', () => {
  it('refuses two registry languages whose CLDR aliases reverse into one key', () => {
    // kmr and ckb are both registry languages; CLDR has kmr → ku, and a future CLDR adding ckb → ku would
    // leave ku pointing at two languages.
    expect(() => registryAliases(source, withAliases({ kmr: 'ku', ckb: 'ku' }))).toThrow(/alias ku: kmr and ckb/);
  });

  it('refuses a CLDR alias that disagrees with MACROLANGUAGE_CHOICES', () => {
    expect(() => registryAliases(source, withAliases({ no: 'nn' }))).toThrow(/alias no: nn and nb/);
  });

  it('accepts the same entry twice', () => {
    expect(registryAliases(source, withAliases({ no: 'nb' }))['no']).toBe('nb');
  });
});

describe('registryLikelySubtags', () => {
  const likely = registryLikelySubtags(source, core);

  it('gives every registry language a likely locale', () => {
    const languages = [...new Set(source.languages.map((l) => l.code.split('-')[0] ?? l.code))];
    expect(languages.filter((language) => likely[language] === undefined)).toEqual([]);
  });

  it("keeps what CLDR files under a reversed alias's source, in the registry language", () => {
    // CLDR 48 has kmr → ku, and keys Kurmanji's likely subtags as ku; the registry reverses the alias.
    expect(core.likelySubtags['kmr']).toBeUndefined();
    expect([likely['kmr'], likely['kmr-Arab'], likely['kmr-IQ']]).toEqual(['kmr-Latn-TR', 'kmr-Arab-IQ', 'kmr-Arab-IQ']);
    expect([likely['bcl'], likely['mhr']]).toEqual(['bcl-Latn-PH', 'mhr-Cyrl-RU']);
    expect(likely['ku']).toBeUndefined();
  });

  it('refuses a rewritten entry that meets one CLDR files under the registry language', () => {
    const clash = { ...core, likelySubtags: { ...core.likelySubtags, kmr: 'kmr-Latn-AM' } };
    expect(() => registryLikelySubtags(source, clash)).toThrow(/likely kmr: kmr-Latn-AM and kmr-Latn-TR/);
  });
});

describe('registryParentLocales keeps every kind of CLDR parent from a registry language', () => {
  const parents = registryParentLocales(source, core);

  it('keeps parents within the language, into another language, and to the root', () => {
    expect(parents['pt-AO']).toBe('pt-PT');
    expect(parents['zh-Hant-MO']).toBe('zh-Hant-HK');
    expect(parents['hi-Latn']).toBe('en-IN');
    expect(parents['ht']).toBe('fr-HT');
    expect(parents['zh-Hant']).toBe('und');
  });

  it('leaves out a language the registry does not hold', () => {
    // CLDR 48 has blt-Latn → und; blt (Tai Dam) is not a registry language.
    expect(core.parentLocales['blt-Latn']).toBe('und');
    expect(parents['blt-Latn']).toBeUndefined();
  });
});

describe('the plural locales (decisions.md PD-140)', () => {
  const claims = readPluralClaims();
  const needing = source.languages
    .filter((l) => l.plurals === 'cldr' && ENGINES.some((engine) => (claims[engine]?.[l.code] ?? 'unclaimed') === 'unclaimed'))
    .map((l) => l.code);

  it('reads a plural claim for every probed engine', () => {
    expect(Object.keys(claims).sort()).toEqual([...ENGINES].sort());
    // The three readings: WebKit claims hmn and has no plural rules for it, Hermes selects by CLDR's rules for uz-Cyrl,
    // WebKit does not claim kmr.
    expect([claims['webkit']?.['hmn'], claims['hermes-ios']?.['uz-Cyrl'], claims['webkit']?.['kmr']]).toEqual(['claimed', 'usable', 'unclaimed']);
  });

  it('name, for every plurals: cldr language some probed engine does not claim, a locale usable in every probed engine, but a pinned one', () => {
    const { locales, unserved } = pluralLocales(source, cores, claims);
    // A language with no plural locale is a pinned exception (`plural-exceptions.ts`) or a failure here.
    expect([...unserved].sort()).toEqual([...new Set(PLURAL_EXCEPTIONS.map((e) => e.code))].sort());
    expect(Object.fromEntries(locales)).toEqual(PLURAL_LOCALES);
    expect(Object.keys(PLURAL_LOCALES)).toEqual(needing.filter((code) => !unserved.includes(code)));
    expect(needing.length).toBeGreaterThan(0);
    for (const locale of new Set(Object.values(PLURAL_LOCALES))) {
      expect(ENGINES.filter((engine) => claims[engine]?.[locale] !== 'usable'), `${locale} is not usable in`).toEqual([]);
    }
  });

  it('a plural locale has the language\'s rules under every CLDR release the derivation reads', () => {
    expect(cores.map((c) => c.version)).toEqual(['48.0.0', '49.0.0']);
    expect(CLDR_RELEASES[0]).toBe('cldr-core');
    const differing = Object.entries(PLURAL_LOCALES).flatMap(([code, locale]) =>
      cores.filter((c) => pluralSignature(locale, c) !== pluralSignature(code, c)).map((c) => `${code} as ${locale} under ${c.version}`),
    );
    expect(differing).toEqual([]);
    expect(Object.keys(PLURAL_LOCALES).length).toBeGreaterThan(0);
  });

  it('take the candidate of the lowest tier, the first by code among several', () => {
    const tier = (code: string) => source.languages.find((l) => l.code === code)?.tier;
    const usable = (code: string) => ENGINES.every((engine) => claims[engine]?.[code] === 'usable');
    for (const [code, locale] of Object.entries(PLURAL_LOCALES)) {
      const signature = signatures(code);
      const candidates = source.languages.filter((l) => l.plurals === 'cldr' && usable(l.code) && signatures(l.code) === signature);
      const lowest = Math.min(...candidates.map((l) => l.tier));
      expect(locale, code).toBe(candidates.filter((l) => l.tier === lowest).map((l) => l.code).sort()[0]);
    }
    // Not vacuous: ny has candidates in three tiers and two in its lowest; tpi's lowest is Tier 0.
    expect([PLURAL_LOCALES['ny'], tier('ha'), tier('nb'), tier('ee')]).toEqual(['ha', 1, 1, 2]);
    expect([PLURAL_LOCALES['tpi'], tier('id'), tier('ja')]).toEqual(['id', 0, 0]);
  });

  it('control: the pick follows tier and code, not the registry\'s order', () => {
    const pick = (languages: typeof source.languages) => Object.fromEntries(pluralLocales({ ...source, languages }, cores, claims).locales)['ny'];
    expect(pick([...source.languages].reverse())).toBe('ha');
    // nb, a candidate of ha's tier, moved to Tier 0.
    expect(pick(source.languages.map((l) => (l.code === 'nb' ? { ...l, tier: 0 as const } : l)))).toBe('nb');
  });

  it('control: a locale an engine claims but whose rules are not usable there is no candidate', () => {
    const named = PLURAL_LOCALES['ny']!;
    const moved = { ...claims, workerd: { ...claims['workerd'], [named]: 'claimed' as const } };
    const renamed = Object.fromEntries(pluralLocales(source, cores, moved).locales)['ny'];
    expect(renamed).toBeDefined();
    expect(renamed).not.toBe(named);
  });

  it('select as the language does in Node, which claims both: cardinal, ordinal and range, whole and fractional counts', () => {
    const counts = [...Array.from({ length: 131 }, (_, n) => n), 1000, 1000000, 0.5, 1.5, 2.5, 21.5];
    const ends = [0, 1, 2, 3, 5, 11, 21, 100, 1.5];
    type Ranged = Intl.PluralRules & { selectRange(start: number, end: number): string };
    for (const [code, locale] of Object.entries(PLURAL_LOCALES)) {
      expect(Intl.PluralRules.supportedLocalesOf([code, locale], { localeMatcher: 'lookup' }), code).toHaveLength(2);
      for (const options of [{}, { minimumFractionDigits: 1 }, { minimumFractionDigits: 2 }, { type: 'ordinal' }] as Intl.PluralRulesOptions[]) {
        const [own, named] = [new Intl.PluralRules(code, options) as Ranged, new Intl.PluralRules(locale, options) as Ranged];
        const label = `${code} as ${locale} ${JSON.stringify(options)}`;
        expect(named.resolvedOptions().pluralCategories, label).toEqual(own.resolvedOptions().pluralCategories);
        expect(counts.map((n) => named.select(n)), label).toEqual(counts.map((n) => own.select(n)));
        const ranges = ends.flatMap((start) => ends.filter((end) => end > start).map((end) => [start, end] as const));
        expect(ranges.map(([a, b]) => named.selectRange(a, b)), `${label} ranges`).toEqual(ranges.map(([a, b]) => own.selectRange(a, b)));
      }
    }
  });

  it('control: a signature tells rules apart by cardinal, by ordinal and by range, and reads an alias and a truncation', () => {
    expect(pluralSignature('ny', core)).not.toBe(pluralSignature('ru', core)); // cardinal
    expect(pluralSignature('ny', core)).not.toBe(pluralSignature('sv', core)); // ordinal: sv has one
    expect(pluralSignature('ny', core)).not.toBe(pluralSignature('tr', core)); // range: tr's other–one is one
    expect(pluralSignature('kmr', core)).toBe(pluralSignature('ny', core)); // kmr reads ku
    expect(pluralSignature('yue-Hant', core)).toBe(pluralSignature('tpi', core)); // yue-Hant reads yue
    expect(pluralSignature('ace', core)).toBeUndefined();
  });

  it('control: a language whose rules no claimed locale has is unserved, and one whose locale stops matching is renamed', () => {
    const onlyEnglish = Object.fromEntries(
      ENGINES.map((engine) => [engine, Object.fromEntries(source.languages.map((l) => [l.code, l.code === 'en' ? ('usable' as const) : ('unclaimed' as const)]))]),
    );
    expect(pluralLocales(source, cores, onlyEnglish).unserved).toContain('ny');
    expect(pluralLocales(source, cores, onlyEnglish).locales).toEqual([]);
    const named = PLURAL_LOCALES['ny']!;
    const drifted: CldrCore = {
      ...core,
      plurals: { ...core.plurals, cardinal: { ...core.plurals.cardinal, [named]: core.plurals.cardinal['ru']! } },
    };
    const renamed = Object.fromEntries(pluralLocales(source, [drifted, ...cores.slice(1)], claims).locales)['ny'];
    expect(renamed).toBeDefined();
    expect(renamed).not.toBe(named);
  });

  it('control: a language with no claim on record in one engine needs a plural locale', () => {
    const noRecord = { ...claims, node: { ...claims['node'], de: 'unclaimed' as const } };
    expect(Object.fromEntries(pluralLocales(source, cores, noRecord).locales)['de']).toBeDefined();
  });
});

describe('the date calendars (decisions.md decision 83)', () => {
  it('are fa and ps in the Persian calendar and th in the Buddhist, and azb dates as fa', () => {
    expect(DATE_CALENDARS).toEqual({ fa: 'persian', ps: 'persian', th: 'buddhist' });
    expect(resolveFormatLocale('azb', 'date')).toBe('fa');
  });

  it('are what the registry and every cldr-core release derive', () => {
    expect(cores.map((c) => c.version)).toEqual(['48.0.0', '49.0.0']);
    expect(dateCalendars(source, cores)).toEqual(DATE_CALENDARS);
  });

  /**
   * A cldr-core with only these likely subtags and calendar preferences: every region not named prefers the
   * Gregorian calendar, as CLDR's `001` does.
   */
  const stub = (version: string, likelySubtags: Record<string, string>, calendars: Record<string, string[]>): CldrCore => ({
    ...core,
    version,
    likelySubtags,
    calendarPreference: { '001': ['gregorian'], ...calendars },
  });
  const one = (locale: string, c: CldrCore): string | undefined => dateCalendarsOf([locale], [c])[locale];

  it("takes the tag's own region first", () => {
    // fa's likely region (IR) is given the Gregorian calendar, its own region (AF) the Persian.
    expect(one('fa-AF', stub('s', { fa: 'fa-Arab-IR' }, { AF: ['persian', 'gregorian'] }))).toBe('persian');
    // A regional tag whose language has no likely-subtags entry still has its region.
    expect(one('zz-TH', stub('s', {}, { TH: ['buddhist', 'gregorian'] }))).toBe('buddhist');
  });

  it("takes the full tag's likely-subtags entry before its language's", () => {
    // pa-Arab is likely in PK, pa in IN.
    const c = stub('s', { pa: 'pa-Guru-IN', 'pa-Arab': 'pa-Arab-PK' }, { PK: ['persian', 'gregorian'] });
    expect(one('pa-Arab', c)).toBe('persian');
    expect(one('pa', c)).toBeUndefined();
  });

  it("takes the language's likely-subtags entry where the full tag has none", () => {
    expect(one('zz-Latn', stub('s', { zz: 'zz-Latn-TH' }, { TH: ['buddhist', 'gregorian'] }))).toBe('buddhist');
  });

  it("adds no entry for a locale with no region, never falling back to und's", () => {
    expect(one('zz', stub('s', { und: 'und-Latn-TH' }, { TH: ['buddhist', 'gregorian'] }))).toBeUndefined();
  });

  it('writes the calendar as its -u-ca- value, and leaves a Gregorian one out', () => {
    const c = stub('s', {}, { ET: ['ethiopic-amete-alem'], US: ['gregorian', 'buddhist'] });
    expect(dateCalendarsOf(['zz-ET', 'zz-US'], [c])).toEqual({ 'zz-ET': 'ethioaa' });
  });

  it("derives over each language's date locale: its format_locale where its date set is missing", () => {
    // azb lacks a date set and dates as its format_locale; pointed at a Thai-region tag, that tag gets the entry.
    const proxied = {
      ...source,
      languages: source.languages.map((l) => (l.code === 'azb' ? { ...l, formatLocale: 'zz-TH' } : l)),
    };
    expect(dateCalendars(proxied, [stub('s', {}, { TH: ['buddhist', 'gregorian'] })])).toEqual({ 'zz-TH': 'buddhist' });
  });

  it('name AF and IR for the Persian calendar and TH for the Buddhist, as every cldr-core release derives', () => {
    expect(DATE_CALENDAR_REGIONS).toEqual({ AF: 'persian', IR: 'persian', TH: 'buddhist' });
    expect(dateCalendarRegions(DATE_CALENDARS, cores)).toEqual(DATE_CALENDAR_REGIONS);
  });

  it('name only a region whose first calendar is one of the date calendars', () => {
    const c = stub('s', {}, { TH: ['buddhist', 'gregorian'], ET: ['ethiopic-amete-alem'], US: ['gregorian', 'buddhist'] });
    expect(dateCalendarRegions({ th: 'buddhist' }, [c])).toEqual({ TH: 'buddhist' });
    expect(dateCalendarRegions({ th: 'buddhist', am: 'ethioaa' }, [c])).toEqual({ ET: 'ethioaa', TH: 'buddhist' });
  });

  it('stop where two releases give a region different first calendars, naming the region and both releases', () => {
    const older = stub('48.0.0', {}, { TH: ['buddhist', 'gregorian'] });
    const newer = stub('49.0.0', {}, { TH: ['gregorian', 'buddhist'] });
    expect(() => dateCalendarRegions({ th: 'buddhist' }, [older, newer])).toThrow(/TH: buddhist under cldr-core 48\.0\.0 and gregory under 49\.0\.0/);
  });

  it('list fa-AF and ps-PK as the regional locales CLDR has of a date language, as every cldr-core release derives', () => {
    expect(DATE_CALENDAR_LOCALES).toEqual(['fa-AF', 'ps-PK']);
    expect(dateCalendarLocales(DATE_CALENDARS, cores)).toEqual(DATE_CALENDAR_LOCALES);
  });

  it('list only a language-region locale of a language in the date calendars', () => {
    const c = { ...stub('s', {}, {}), availableLocales: ['th', 'th-TH', 'th-Thai-TH', 'fa-AF', 'de-AT', 'es-419'] };
    expect(dateCalendarLocales({ th: 'buddhist', fa: 'persian' }, [c])).toEqual(['fa-AF', 'th-TH']);
  });

  it('stop where two releases list different regional locales, naming the locale and both releases', () => {
    const older = { ...stub('48.0.0', {}, {}), availableLocales: ['fa', 'fa-AF'] };
    const newer = { ...stub('49.0.0', {}, {}), availableLocales: ['fa', 'fa-AF', 'fa-TJ'] };
    expect(() => dateCalendarLocales({ fa: 'persian' }, [older, newer])).toThrow(/fa-TJ: listed under only one of cldr-core 48\.0\.0 and 49\.0\.0/);
  });

  it('stops where two releases give a locale different calendars, naming the locale and both releases', () => {
    const likely = { th: 'th-Thai-TH' };
    const older = stub('48.0.0', likely, { TH: ['buddhist', 'gregorian'] });
    const newer = stub('49.0.0', likely, { TH: ['gregorian', 'buddhist'] });
    expect(() => dateCalendarsOf(['th'], [older, newer])).toThrow(/th: buddhist under cldr-core 48\.0\.0 and no calendar other than the Gregorian under 49\.0\.0/);
    expect(dateCalendarsOf(['th'], [older, older])).toEqual({ th: 'buddhist' });
  });
});
