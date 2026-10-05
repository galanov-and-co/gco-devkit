/** The generator's alias, likely-subtag and parent-locale tables, against CLDR 48 and fixtures it does not contain. */
import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import {
  REGISTRY_YAML,
  pluralLocales,
  pluralSignature,
  readCldrCore,
  readPluralClaims,
  registryAliases,
  registryLikelySubtags,
  registryParentLocales,
} from '../../scripts/registry-build.ts';
import { PLURAL_LOCALES } from '../../src/registry/format.generated.js';
import { ENGINES } from '../../src/registry/sets.js';
import type { CldrCore } from '../../scripts/registry-build.ts';
import { readRegistrySource } from '../../scripts/registry/source.ts';

const source = readRegistrySource(readFileSync(REGISTRY_YAML, 'utf8'));
const core = readCldrCore();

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
    .filter((l) => l.plurals === 'cldr' && ENGINES.some((engine) => claims[engine]?.[l.code] !== true))
    .map((l) => l.code);

  it('reads a plural claim for every probed engine', () => {
    expect(Object.keys(claims).sort()).toEqual([...ENGINES].sort());
  });

  it('name, for every plurals: cldr language some probed engine does not claim, a locale every probed engine claims', () => {
    const { locales, unserved } = pluralLocales(source, core, claims);
    expect(unserved).toEqual([]);
    expect(Object.fromEntries(locales)).toEqual(PLURAL_LOCALES);
    expect(Object.keys(PLURAL_LOCALES)).toEqual(needing);
    expect(needing.length).toBeGreaterThan(0);
    for (const locale of new Set(Object.values(PLURAL_LOCALES))) {
      expect(ENGINES.filter((engine) => claims[engine]?.[locale] !== true), `${locale} is not claimed by`).toEqual([]);
    }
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
      ENGINES.map((engine) => [engine, Object.fromEntries(source.languages.map((l) => [l.code, l.code === 'en']))]),
    );
    expect(pluralLocales(source, core, onlyEnglish).unserved).toContain('ny');
    expect(pluralLocales(source, core, onlyEnglish).locales).toEqual([]);
    const named = PLURAL_LOCALES['ny']!;
    const drifted: CldrCore = {
      ...core,
      plurals: { ...core.plurals, cardinal: { ...core.plurals.cardinal, [named]: core.plurals.cardinal['ru']! } },
    };
    const renamed = Object.fromEntries(pluralLocales(source, drifted, claims).locales)['ny'];
    expect(renamed).toBeDefined();
    expect(renamed).not.toBe(named);
  });

  it('control: a language with no claim on record in one engine needs a plural locale', () => {
    const noRecord = { ...claims, node: { ...claims['node'], de: null } };
    expect(Object.fromEntries(pluralLocales(source, core, noRecord).locales)['de']).toBeDefined();
  });
});
