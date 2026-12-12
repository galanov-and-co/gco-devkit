/**
 * `pnpm -C packages/i18n registry:build` compiles `registry/languages.yaml` into the modules the runtime
 * imports; `registry:check` fails when a committed module differs from what the source generates.
 *
 *   node scripts/registry-build.ts          write the generated modules
 *   node scripts/registry-build.ts --check  exit 1 naming each stale module
 *
 * Two modules, so the formatters in `.` carry only what format resolution reads:
 * - `src/registry/data.generated.ts` for `./registry`: every language, the pseudo-locales, the excluded codes,
 *   the probed builds, the browser allowlist, and the alias, likely-subtags and
 *   parent-locale tables the matcher reads, limited to the registry's languages;
 * - `src/registry/format.generated.ts` for `.`: the `format_locale` and missing data sets of each language CLDR
 *   or the pinned FormatJS install (with the carried files) lacks a set for, the languages whose plural rules are `other` only, and the plural locale of each language
 *   some probed engine does not claim for `Intl.PluralRules`, and the date locales whose calendar is not Gregorian.
 *
 * The alias, likely-subtags and parent-locale tables come from the `cldr-core` devDependency, pinned to the CLDR the probe
 * judged against (`registry/probe/cldr.json`); a mismatch is refused. The plural locales come from the plural tables of
 * each release in `CLDR_RELEASES` (that one and newer ones, decision 81) and from the claims in
 * `registry/probe/<engine>.json`; the date calendars from the likely subtags and calendar preferences of each release
 * (decision 83).
 */

import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { BROWSER_ENGINES, CAPABILITY_SETS, DATA_SETS, ENGINES, FORMAT_DATA_SETS } from '../src/registry/sets.ts';
import type { DataSet } from '../src/registry/sets.ts';
import { hasFormatJsData } from './registry/format-resolve.ts';
import { readRegistrySource } from './registry/source.ts';
import type { RegistrySource, SourceLanguage } from './registry/source.ts';

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const REGISTRY_YAML = path.join(packageRoot, 'registry', 'languages.yaml');
export const DATA_MODULE = path.join(packageRoot, 'src', 'registry', 'data.generated.ts');
export const FORMAT_MODULE = path.join(packageRoot, 'src', 'registry', 'format.generated.ts');
const PROBE_DIR = path.join(packageRoot, 'registry', 'probe');
const CLDR_SNAPSHOT = path.join(PROBE_DIR, 'cldr.json');

/** The `cldr-core` supplemental tables the matcher, the plural locales and the date calendars read. */
export interface CldrCore {
  readonly version: string;
  /** `likelySubtags.json`: `zh-TW` → `zh-Hant-TW`. */
  readonly likelySubtags: Readonly<Record<string, string>>;
  /** `aliases.json` languageAlias: `iw` → `he`, `sh` → `sr-Latn`. */
  readonly languageAliases: Readonly<Record<string, string>>;
  /** `parentLocales.json` parentLocale: `pt-AO` → `pt-PT`, `en-AU` → `en-001`. */
  readonly parentLocales: Readonly<Record<string, string>>;
  /** `plurals.json`, `ordinals.json` and `pluralRanges.json`, each keyed by CLDR language. */
  readonly plurals: {
    readonly cardinal: Readonly<Record<string, Readonly<Record<string, string>>>>;
    readonly ordinal: Readonly<Record<string, Readonly<Record<string, string>>>>;
    readonly ranges: Readonly<Record<string, Readonly<Record<string, string>>>>;
  };
  /** `calendarPreferenceData.json`: per region, its calendars by preference (`TH` → `buddhist`, `gregorian`). */
  readonly calendarPreference: Readonly<Record<string, readonly string[]>>;
  /** `availableLocales.json`'s `full` list: the locales CLDR has data for, a default-content locale (`fa-IR`) not among them. */
  readonly availableLocales: readonly string[];
}

/**
 * The cldr-core releases the plural locales are derived against (decision 81): the pinned one first, the one the
 * probe judged against, then each newer CLDR a probed engine may ship, installed under an npm alias.
 */
export const CLDR_RELEASES = ['cldr-core', 'cldr-core-49'] as const;

/** The tables of one cldr-core release, by default the pinned one. */
export function readCldrCore(release: (typeof CLDR_RELEASES)[number] = CLDR_RELEASES[0]): CldrCore {
  const require = createRequire(import.meta.url);
  const version = (require(`${release}/package.json`) as { version: string }).version;
  const likely = require(`${release}/supplemental/likelySubtags.json`) as {
    supplemental: { likelySubtags: Record<string, string> };
  };
  const aliases = require(`${release}/supplemental/aliases.json`) as {
    supplemental: { metadata: { alias: { languageAlias: Record<string, { _replacement: string }> } } };
  };
  const languageAliases = Object.fromEntries(
    Object.entries(aliases.supplemental.metadata.alias.languageAlias).map(([from, { _replacement }]) => [
      from,
      _replacement.replaceAll('_', '-'),
    ]),
  );
  const parents = require(`${release}/supplemental/parentLocales.json`) as {
    supplemental: { parentLocales: { parentLocale: Record<string, string> } };
  };
  const parentLocales = Object.fromEntries(
    Object.entries(parents.supplemental.parentLocales.parentLocale).map(([from, to]) => [
      from.replaceAll('_', '-'),
      to.replaceAll('_', '-'),
    ]),
  );
  type Table = Record<string, Record<string, string>>;
  const cardinal = require(`${release}/supplemental/plurals.json`) as { supplemental: { 'plurals-type-cardinal': Table } };
  const ordinal = require(`${release}/supplemental/ordinals.json`) as { supplemental: { 'plurals-type-ordinal': Table } };
  const ranges = require(`${release}/supplemental/pluralRanges.json`) as { supplemental: { plurals: Table } };
  const calendars = require(`${release}/supplemental/calendarPreferenceData.json`) as {
    supplemental: { calendarPreferenceData: Record<string, string[]> };
  };
  const available = require(`${release}/availableLocales.json`) as { availableLocales: { full: string[] } };
  return {
    version,
    likelySubtags: likely.supplemental.likelySubtags,
    languageAliases,
    parentLocales,
    plurals: {
      cardinal: cardinal.supplemental['plurals-type-cardinal'],
      ordinal: ordinal.supplemental['plurals-type-ordinal'],
      ranges: ranges.supplemental.plurals,
    },
    calendarPreference: calendars.supplemental.calendarPreferenceData,
    availableLocales: available.availableLocales.full,
  };
}

const mask = <K extends string>(sets: readonly K[], flags: Readonly<Record<K, boolean>>): number =>
  sets.reduce((bits, set, i) => (flags[set] ? bits | (1 << i) : bits), 0);

const languageOf = (tag: string): string => tag.split('-')[0] ?? tag;

/**
 * The browser allowlist: per Tier 0 language, the data sets every browser engine the probe measured printed CLDR's
 * data and the pinned FormatJS's output for (a calendar-exception date set: CLDR's data alone). A language or set not
 * listed loads its FormatJS data on the page.
 */
export function browserAllowlist(source: RegistrySource): Record<string, DataSet[]> {
  return Object.fromEntries(
    source.languages
      .filter((language) => language.tier === 0)
      .map((language) => [
        language.code,
        DATA_SETS.filter((set) => BROWSER_ENGINES.every((engine) => language.capabilities[engine][set])),
      ]),
  );
}

/**
 * Macrolanguages the registry serves through one of their individual languages, where CLDR records no alias
 * either way. Each is our choice, not CLDR's:
 * - `no` → `nb`. CLDR 48 has no alias for `no`; its parentLocales makes `no` the parent of both `nb` and `nn`,
 *   so the data does not choose. Bokmål is Norway's majority written standard and what content tagged `no` is
 *   written in, so a device or browser sending `no` or `no-NO` is served `nb`.
 */
export const MACROLANGUAGE_CHOICES: Readonly<Record<string, string>> = { no: 'nb' };

const bare = (tag: string): boolean => /^[a-z]{2,3}$/.test(tag);

/**
 * The aliases the registry reverses, as [CLDR's alias target, registry language] pairs: CLDR records an alias
 * from a registry language to a bare language the registry does not hold (CLDR 48: `kmr` → `ku`, `bcl` → `bik`,
 * `diq` → `zza`, `chm` → `mhr`), and the registry serves the tag devices send (`ku`) as its own (`kmr`).
 */
function reversedAliases(source: RegistrySource, core: CldrCore): (readonly [string, string])[] {
  const languages = new Set(source.languages.map((l) => languageOf(l.code)));
  return Object.entries(core.languageAliases)
    .filter(([from, to]) => bare(from) && languages.has(from) && bare(to) && !languages.has(to))
    .map(([from, to]) => [to, from] as const);
}

/**
 * The alias table the matcher canonicalizes with:
 * - CLDR's languageAlias entries that lead to a registry language, minus any whose key is itself a registry
 *   language (`kmr` stays `kmr`, not CLDR's `ku`);
 * - the reverse of an alias CLDR records from a registry language to a bare language the registry does not
 *   hold (CLDR's `kmr` → `ku` gives `ku` → `kmr`), so the tag devices send reaches the language the registry
 *   declares: `ku`, `bik`, `zza` and `chm` in CLDR 48;
 * - {@link MACROLANGUAGE_CHOICES}.
 * Two entries for one key are refused.
 */
export function registryAliases(source: RegistrySource, core: CldrCore): Record<string, string> {
  const languages = new Set(source.languages.map((l) => languageOf(l.code)));
  const aliases = new Map<string, string>();
  const add = (from: string, to: string, why: string): void => {
    const held = aliases.get(from);
    if (held !== undefined && held !== to) throw new Error(`alias ${from}: ${held} and ${to} (${why})`);
    aliases.set(from, to);
  };
  for (const [from, to] of Object.entries(core.languageAliases)) {
    if (bare(from) && !languages.has(from) && languages.has(languageOf(to))) add(from, to, 'CLDR');
  }
  for (const [from, to] of reversedAliases(source, core)) add(from, to, `the reverse of CLDR's ${to} → ${from}`);
  for (const [from, to] of Object.entries(MACROLANGUAGE_CHOICES)) {
    if (languages.has(from) || !languages.has(to)) throw new Error(`MACROLANGUAGE_CHOICES ${from} → ${to} no longer fits the registry`);
    add(from, to, 'MACROLANGUAGE_CHOICES');
  }
  return Object.fromEntries([...aliases].sort(([a], [b]) => (a < b ? -1 : 1)));
}

/**
 * CLDR's likely subtags whose language is a registry language's, keyed and valued as BCP 47 tags. CLDR files a
 * reversed alias's likely subtags under its own spelling (`ku` = `ku-Latn-TR`, and nothing under `kmr`), so
 * those entries are kept rewritten into the registry language (`kmr` = `kmr-Latn-TR`, `kmr-Arab` =
 * `kmr-Arab-IQ`). A rewritten entry meeting one CLDR files under the registry language is refused.
 */
export function registryLikelySubtags(source: RegistrySource, core: CldrCore): Record<string, string> {
  const languages = new Set(source.languages.map((l) => languageOf(l.code)));
  for (const pseudo of source.pseudo) languages.add(languageOf(pseudo.code));
  const likely = new Map(Object.entries(core.likelySubtags).filter(([from]) => languages.has(languageOf(from))));
  const respell = (tag: string, to: string): string => [to, ...tag.split('-').slice(1)].join('-');
  for (const [from, to] of reversedAliases(source, core)) {
    for (const [key, value] of Object.entries(core.likelySubtags)) {
      if (languageOf(key) !== from) continue;
      const [k, v] = [respell(key, to), respell(value, to)];
      const held = likely.get(k);
      if (held !== undefined && held !== v) throw new Error(`likely ${k}: ${held} and ${v} (CLDR's ${key})`);
      likely.set(k, v);
    }
  }
  return Object.fromEntries([...likely].sort(([a], [b]) => (a < b ? -1 : 1)));
}

/**
 * CLDR's explicit parent locales from a registry language, which the matcher's parent chain reads. CLDR lists
 * only the exceptions to truncation (UTS #35, Parent Locales), so every kind is kept:
 * - within the language: `pt-AO` → `pt-PT`, `en-AU` → `en-001`, `zh-Hant-MO` → `zh-Hant-HK`;
 * - into another language: `hi-Latn` → `en-IN`, `ht` → `fr-HT`;
 * - to the root, `und`, where truncation would cross a script: `zh-Hant`, `sr-Latn`, `pa-Arab`.
 */
export function registryParentLocales(source: RegistrySource, core: CldrCore): Record<string, string> {
  const languages = new Set(source.languages.map((l) => languageOf(l.code)));
  return Object.fromEntries(
    Object.entries(core.parentLocales)
      .filter(([from]) => languages.has(languageOf(from)))
      .sort(([a], [b]) => (a < b ? -1 : 1)),
  );
}

const HEADER = (what: string): string =>
  `// GENERATED by scripts/registry-build.ts from registry/languages.yaml${what}. Do not edit:\n` +
  '// change the source and run `pnpm -C packages/i18n registry:build`; `registry:check` fails on drift.\n' +
  '// Derived from Unicode CLDR data (cldr-core), under the Unicode License v3: see LICENSE-UNICODE.\n' +
  '/* eslint-disable */\n';

const json = (value: unknown): string => JSON.stringify(value);

function languageRow(l: SourceLanguage): string {
  return json([
    l.code,
    l.name,
    l.nativeName,
    l.tier,
    l.script,
    l.direction,
    l.plurals,
    l.formatLocale ?? null,
    mask(DATA_SETS, l.cldr),
    ENGINES.map((engine) => mask(CAPABILITY_SETS, l.capabilities[engine])),
    l.glotlid,
    l.lid,
    l.glotlidAccepted ?? [l.glotlid],
  ]);
}

export function generateDataModule(source: RegistrySource, core: CldrCore): string {
  const record = (value: Record<string, unknown>): string =>
    `{\n${Object.entries(value)
      .map(([key, v]) => `  ${json(key)}: ${json(v)},`)
      .join('\n')}\n}`;
  const list = (rows: readonly string[]): string => `[\n${rows.map((row) => `  ${row},`).join('\n')}\n]`;
  return [
    HEADER(' and cldr-core'),
    "import type { DataSet } from './sets.js';",
    "import type { ExcludedRow, LanguageRow, ProbedRow, PseudoRow } from './types.js';",
    '',
    `/** The cldr-core version the alias and likely-subtags tables were read from. */`,
    `export const CLDR_CORE_VERSION = ${json(core.version)};`,
    '',
    `export const LANGUAGE_ROWS: readonly LanguageRow[] = ${list(source.languages.map(languageRow))};`,
    '',
    `export const PSEUDO_ROWS: readonly PseudoRow[] = ${list(
      source.pseudo.map((p) => json([p.code, p.source, p.script, p.direction])),
    )};`,
    '',
    `export const EXCLUDED_ROWS: readonly ExcludedRow[] = ${list(
      source.excluded.map((e) => json([e.code, e.name, e.ruled])),
    )};`,
    '',
    `export const PROBED_ROWS: readonly ProbedRow[] = ${list(
      source.probed.map((p) => json([p.engine, p.build, p.measured])),
    )};`,
    '',
    `export const BROWSER_ALLOWLIST: Readonly<Record<string, readonly DataSet[]>> = ${record(browserAllowlist(source))};`,
    '',
    `export const LANGUAGE_ALIASES: Readonly<Record<string, string>> = ${record(registryAliases(source, core))};`,
    '',
    `export const LIKELY_SUBTAGS: Readonly<Record<string, string>> = ${record(registryLikelySubtags(source, core))};`,
    '',
    `export const PARENT_LOCALES: Readonly<Record<string, string>> = ${record(registryParentLocales(source, core))};`,
    '',
  ].join('\n');
}

/**
 * The languages the registry holds in one script only, and only as a scripted code: `[language, code]`. `pa` and
 * `pa-Arab` are two scripts, and `yue-Hant` is one, so `yue` → `yue-Hant` and `pa` has no entry.
 */
function scriptedCodes(source: RegistrySource): (readonly [string, string])[] {
  const byLanguage = new Map<string, { scripts: Set<string>; codes: string[] }>();
  for (const l of source.languages) {
    const language = l.code.split('-')[0] ?? l.code;
    const entry = byLanguage.get(language) ?? { scripts: new Set<string>(), codes: [] };
    entry.scripts.add(l.script);
    entry.codes.push(l.code);
    byLanguage.set(language, entry);
  }
  return [...byLanguage]
    .filter(([language, { scripts, codes }]) => scripts.size === 1 && codes.length === 1 && codes[0] !== language)
    .map(([language, { codes }]) => [language, codes[0] ?? language] as const);
}

/**
 * Per probed engine, each registry code's `Intl.PluralRules` as probed: `usable` (claimed, CLDR's rules, the same
 * under both default locales), `claimed` (claimed, not usable) or `unclaimed` (not claimed, or no claim on record).
 */
export type PluralClaim = 'usable' | 'claimed' | 'unclaimed';
export type PluralClaims = Readonly<Record<string, Readonly<Record<string, PluralClaim>>>>;

/** The plural claims of every engine with a committed `registry/probe/<engine>.json`. */
export function readPluralClaims(): PluralClaims {
  const claims: Record<string, Record<string, PluralClaim>> = {};
  for (const file of readdirSync(PROBE_DIR).sort()) {
    const probe = JSON.parse(readFileSync(path.join(PROBE_DIR, file), 'utf8')) as {
      engine?: string;
      sets?: readonly string[];
      claimed?: Record<string, readonly boolean[]>;
      verdicts?: Record<string, readonly string[]>;
    };
    if (probe.engine === undefined || probe.sets === undefined || probe.claimed === undefined) continue;
    const plural = probe.sets.indexOf('plural');
    const usable = (code: string): boolean => ['own', 'cldrRoot'].includes(probe.verdicts?.[code]?.[plural] ?? '');
    claims[probe.engine] = Object.fromEntries(
      Object.entries(probe.claimed).map(([code, flags]) => [code, flags[plural] !== true ? 'unclaimed' : usable(code) ? 'usable' : 'claimed']),
    );
  }
  return claims;
}

const CATEGORIES = ['zero', 'one', 'two', 'few', 'many', 'other'] as const;

/** A CLDR rule table as category → condition, the `@integer` and `@decimal` samples dropped. */
function conditions(table: Readonly<Record<string, string>> | undefined): Record<string, string> {
  return Object.fromEntries(
    CATEGORIES.flatMap((category) => {
      const rule = table?.[`pluralRule-count-${category}`];
      return rule === undefined ? [] : [[category, (rule.split('@')[0] ?? '').trim()]];
    }),
  );
}

/**
 * What decides every plural selection of a registry code, as one comparable string: its cardinal conditions, its
 * ordinal conditions (`other` only where CLDR lists none), and the category of each range of two cardinal
 * categories, `other` where CLDR's range table has no entry, which is what ICU selects. `undefined` where CLDR has
 * no cardinal rules for the code, its alias (`kmr` reads `ku`) or a truncation of it (`yue-Hant` reads `yue`).
 */
export function pluralSignature(code: string, core: CldrCore): string | undefined {
  const { cardinal, ordinal, ranges } = core.plurals;
  let locale = core.languageAliases[code] ?? code;
  while (cardinal[locale] === undefined) {
    const cut = locale.lastIndexOf('-');
    if (cut === -1) return undefined;
    locale = locale.slice(0, cut);
  }
  const own = conditions(cardinal[locale]);
  const categories = Object.keys(own);
  const range = categories.flatMap((start) =>
    categories.map((end) => ranges[locale]?.[`pluralRange-start-${start}-end-${end}`] ?? 'other'),
  );
  return json([own, ordinal[locale] === undefined ? { other: '' } : conditions(ordinal[locale]), range]);
}

/**
 * The plural locale of each `plurals: cldr` language some probed engine does not claim for `Intl.PluralRules`:
 * of the registry languages whose plural rules are usable in every probed engine and whose
 * `pluralSignature` is the language's under each release in `cores` (`CLDR_RELEASES`, decision 81), the one of the
 * lowest tier, the first by code among several. A widely shipped language is the one an engine is least likely to
 * drop. `unserved` lists the languages with no such locale.
 */
export function pluralLocales(
  source: RegistrySource,
  cores: readonly CldrCore[],
  claims: PluralClaims,
): { locales: (readonly [code: string, locale: string])[]; unserved: string[] } {
  const engines = Object.values(claims);
  const withRules = source.languages.filter((l) => l.plurals === 'cldr');
  const usableEverywhere = withRules
    .filter((l) => engines.every((claimed) => claimed[l.code] === 'usable'))
    .sort((a, b) => a.tier - b.tier || (a.code < b.code ? -1 : a.code > b.code ? 1 : 0));
  const locales: (readonly [string, string])[] = [];
  const unserved: string[] = [];
  for (const language of withRules) {
    if (engines.every((claimed) => claimed[language.code] !== undefined && claimed[language.code] !== 'unclaimed')) continue;
    const signatures = cores.map((core) => pluralSignature(language.code, core));
    const locale = signatures.includes(undefined)
      ? undefined
      : usableEverywhere.find((l) => cores.every((core, i) => pluralSignature(l.code, core) === signatures[i]));
    if (locale === undefined) unserved.push(language.code);
    else locales.push([language.code, locale.code]);
  }
  return { locales, unserved };
}

/**
 * The data sets `l` lacks, as a `DATA_SETS` mask: those CLDR has no data for (the probe's `cldr` flags), and each
 * format set the pinned FormatJS install has no `locale-data` file for and no carried file covers (decision 78).
 */
function missingMask(l: SourceLanguage): number {
  const cldrMissing = mask(DATA_SETS, l.cldr) ^ ((1 << DATA_SETS.length) - 1);
  return FORMAT_DATA_SETS.reduce(
    (bits, set) => (hasFormatJsData(l.code, set) ? bits : bits | (1 << DATA_SETS.indexOf(set))),
    cldrMissing,
  );
}

/** A tag's region subtag, uppercased; `undefined` where it has none before an extension. */
function regionOf(tag: string): string | undefined {
  for (const subtag of tag.split('-').slice(1)) {
    if (subtag.length === 1) return undefined;
    if (/^([a-z]{2}|\d{3})$/i.test(subtag)) return subtag.toUpperCase();
  }
  return undefined;
}

/** CLDR's calendar names whose BCP 47 `-u-ca-` value differs (UTS #35, Unicode Calendar Identifier). */
const CALENDAR_VALUES: Readonly<Record<string, string>> = { gregorian: 'gregory', 'ethiopic-amete-alem': 'ethioaa' };

/**
 * The calendar `locale` writes dates in under `core`, as a `-u-ca-` value, where it is not Gregorian. The locale's
 * calendar region is, in order: its own region; else the region of its entry in the likely subtags, the full tag's
 * (`pa-Arab`) then its language's (`pa`); else none, and the locale has no calendar here. There is no `und` fallback:
 * a language CLDR keeps no likely subtags for (`kmr`, `diq`) is not given the root's region. The region's first
 * calendar in `calendarPreferenceData` decides, `001`'s for a region it does not list.
 */
function dateCalendar(locale: string, core: CldrCore): string | undefined {
  const base = locale.split(/-[a-z0-9]-/i)[0] ?? locale;
  const likely = core.likelySubtags[base] ?? core.likelySubtags[languageOf(base)];
  const region = regionOf(base) ?? (likely === undefined ? undefined : regionOf(likely));
  if (region === undefined) return undefined;
  const first = regionCalendar(region, core);
  return first === undefined || first === 'gregory' ? undefined : first;
}

/** A region's first calendar in `calendarPreferenceData` (`001`'s for a region it does not list), as a `-u-ca-` value. */
function regionCalendar(region: string, core: CldrCore): string | undefined {
  const first = (core.calendarPreference[region] ?? core.calendarPreference['001'])?.[0];
  return first === undefined ? undefined : (CALENDAR_VALUES[first] ?? first);
}

/**
 * Per region `calendarPreferenceData` lists whose first calendar is one of `calendars`' values (the date calendars):
 * that calendar, as a `-u-ca-` value, so that a regional tag of a language in `calendars` takes its region's calendar
 * (`fa-AF` the Persian). It must be the same under every release in `cores`; a region where two differ stops the
 * build, naming the region and both releases.
 */
export function dateCalendarRegions(calendars: Readonly<Record<string, string>>, cores: readonly CldrCore[]): Record<string, string> {
  const wanted = new Set(Object.values(calendars));
  const regions = [...new Set(cores.flatMap((core) => Object.keys(core.calendarPreference)))].filter((r) => r !== '001').sort();
  const named: Record<string, string> = {};
  for (const region of regions) {
    const values = cores.map((core) => regionCalendar(region, core));
    if (!values.some((value) => value !== undefined && wanted.has(value))) continue;
    const differing = values.findIndex((value) => value !== values[0]);
    if (differing !== -1) {
      throw new Error(
        `DATE_CALENDAR_REGIONS ${region}: ${values[0] ?? 'none'} under cldr-core ${cores[0]?.version ?? '?'} and ` +
          `${values[differing] ?? 'none'} under ${cores[differing]?.version ?? '?'}; the releases in CLDR_RELEASES ` +
          'must agree on a region\'s first calendar',
      );
    }
    named[region] = values[0]!;
  }
  return named;
}

/** A language-region locale: `fa-AF`, `es-419`; no script. */
const REGIONAL = /^[a-z]{2,3}-(?:[A-Z]{2}|\d{3})$/;

/**
 * The regional locales CLDR has data for (`availableLocales`) of a language in `calendars` (the date calendars):
 * `fa-AF`, `ps-PK`. An engine's own `Intl` resolves such a tag to itself and writes its region's calendar; it resolves
 * any other regional tag of the language (`th-IR`, `fa-US`) to the language, and writes the language's. A
 * default-content locale (`fa-IR`) is not listed, and its region's calendar is its language's. The list must be the
 * same under every release in `cores`; a locale one release lists and another does not stops the build, naming it.
 */
export function dateCalendarLocales(calendars: Readonly<Record<string, string>>, cores: readonly CldrCore[]): string[] {
  const languages = new Set(Object.keys(calendars).map(languageOf));
  const of = (core: CldrCore): string[] =>
    core.availableLocales.filter((locale) => REGIONAL.test(locale) && languages.has(languageOf(locale))).sort();
  const [first = [], ...rest] = cores.map(of);
  for (const [index, locales] of rest.entries()) {
    const differing = [...first.filter((l) => !locales.includes(l)), ...locales.filter((l) => !first.includes(l))][0];
    if (differing !== undefined) {
      throw new Error(
        `DATE_CALENDAR_LOCALES ${differing}: listed under only one of cldr-core ${cores[0]?.version ?? '?'} and ` +
          `${cores[index + 1]?.version ?? '?'}; the releases in CLDR_RELEASES must agree on a date language's regional locales`,
      );
    }
  }
  return first;
}

/**
 * Per locale of `locales` whose calendar is not Gregorian, that calendar as a `-u-ca-` value (`dateCalendar`). It must
 * be the same under every release in `cores`, as the plural locales are; a locale where two releases differ stops the
 * build, naming the locale and both releases.
 */
export function dateCalendarsOf(locales: readonly string[], cores: readonly CldrCore[]): Record<string, string> {
  const calendars: Record<string, string> = {};
  for (const locale of locales) {
    const values = cores.map((core) => dateCalendar(locale, core));
    const differing = values.findIndex((value) => value !== values[0]);
    if (differing !== -1) {
      const named = (value: string | undefined): string => value ?? 'no calendar other than the Gregorian';
      throw new Error(
        `DATE_CALENDARS ${locale}: ${named(values[0])} under cldr-core ${cores[0]?.version ?? '?'} and ` +
          `${named(values[differing])} under ${cores[differing]?.version ?? '?'}; the releases in CLDR_RELEASES ` +
          'must agree on a date calendar',
      );
    }
    if (values[0] !== undefined) calendars[locale] = values[0];
  }
  return calendars;
}

/**
 * The date calendars: per date locale of a registry language, the calendar its dates are written in, where that is not
 * Gregorian (`dateCalendarsOf`). A language's date locale is its `format_locale` where its date set is missing (azb
 * dates as fa), else its own code, as `resolveFormatLocale(code, 'date')` resolves it.
 */
export function dateCalendars(source: RegistrySource, cores: readonly CldrCore[]): Record<string, string> {
  const date = 1 << DATA_SETS.indexOf('date');
  const dateLocale = (l: SourceLanguage): string =>
    (missingMask(l) & date) !== 0 && l.formatLocale !== undefined ? l.formatLocale : l.code;
  return dateCalendarsOf(
    [...new Set(source.languages.map(dateLocale))],
    cores,
  );
}

export function generateFormatModule(source: RegistrySource, cores: readonly CldrCore[], claims: PluralClaims): string {
  const proxies = source.languages
    .map((l) => [l.code, l.formatLocale ?? null, missingMask(l)] as const)
    .filter(([, , missing]) => missing !== 0);
  return [
    HEADER(''),
    "import type { FormatProxyRow } from './types.js';",
    '',
    '/**',
    ' * Per language CLDR or the pinned FormatJS lacks a data set for: its `format_locale`, and the mask of the sets it',
    ' * lacks.',
    ' */',
    `export const FORMAT_PROXIES: Readonly<Record<string, FormatProxyRow>> = {\n${proxies
      .map(([code, locale, missing]) => `  ${json(code)}: ${json([locale, missing])},`)
      .join('\n')}\n};`,
    '',
    '/**',
    ' * Per language the registry holds only as one scripted code (`kaa` → `kaa-Latn`): the code a tag without a',
    " * script formats as, as the matcher's single-script rule resolves it.",
    ' */',
    `export const SCRIPTED_CODES: Readonly<Record<string, string>> = {\n${scriptedCodes(source)
      .map(([language, code]) => `  ${json(language)}: ${json(code)},`)
      .join('\n')}\n};`,
    '',
    '/** The languages whose plural rules are `other` only (`plurals: other`). */',
    `export const PLURALS_OTHER: readonly string[] = ${json(
      source.languages.filter((l) => l.plurals === 'other').map((l) => l.code),
    )};`,
    '',
    '/**',
    ' * Per language some probed engine does not claim for `Intl.PluralRules`: a registry language whose CLDR plural rules',
    ' * (cardinal, ordinal, range) are the language\'s under each cldr-core release in `CLDR_RELEASES` and are usable, by',
    ' * the committed verdicts, in every probed engine;',
    ' * of several, the one of the lowest registry tier, then the first by code.',
    ' */',
    `export const PLURAL_LOCALES: Readonly<Record<string, string>> = {\n${pluralLocales(source, cores, claims)
      .locales.map(([code, locale]) => `  ${json(code)}: ${json(locale)},`)
      .join('\n')}\n};`,
    '',
    '/**',
    ' * Per date locale (`resolveFormatLocale(code, \'date\')`) whose calendar is not Gregorian: that calendar, as a',
    " * `-u-ca-` value, the first in cldr-core's `calendarPreferenceData` for the locale's region (its own, else its",
    ' * likely subtags\'), the same under each release in `CLDR_RELEASES`. The pinned FormatJS prints only the',
    ' * Gregorian calendar, so the probe judges these locales\' date sets against CLDR alone (decision 83).',
    ' */',
    `export const DATE_CALENDARS: Readonly<Record<string, string>> = {\n${Object.entries(dateCalendars(source, cores))
      .map(([locale, calendar]) => `  ${json(locale)}: ${json(calendar)},`)
      .join('\n')}\n};`,
    '',
    '/**',
    " * Per region whose first calendar in cldr-core's `calendarPreferenceData` is one of `DATE_CALENDARS`' calendars:",
    ' * that calendar, the same under each release in `CLDR_RELEASES`. A regional tag of `DATE_CALENDAR_LOCALES` takes',
    " * its region's calendar here (`fa-AF` the Persian), and a region not named here the Gregorian (`ps-PK`).",
    ' */',
    `export const DATE_CALENDAR_REGIONS: Readonly<Record<string, string>> = {\n${Object.entries(
      dateCalendarRegions(dateCalendars(source, cores), cores),
    )
      .map(([region, calendar]) => `  ${json(region)}: ${json(calendar)},`)
      .join('\n')}\n};`,
    '',
    '/**',
    " * The regional locales cldr-core's `availableLocales` lists of a language in `DATE_CALENDARS`, the same under each",
    " * release in `CLDR_RELEASES`. Only these take their region's calendar (`DATE_CALENDAR_REGIONS`); any other",
    " * regional tag of the language takes the language's (`th-IR` the Buddhist), as an engine's own `Intl` resolves it.",
    ' */',
    `export const DATE_CALENDAR_LOCALES: readonly string[] = ${json(
      dateCalendarLocales(dateCalendars(source, cores), cores),
    )};`,
    '',
  ].join('\n');
}

/** Every release in `CLDR_RELEASES`, in its order: the pinned one first. */
export const readCldrCores = (): CldrCore[] => CLDR_RELEASES.map((release) => readCldrCore(release));

/** The generated modules, by path, for this source; `cores` as `readCldrCores` returns them, the pinned one first. */
export function generate(yamlText: string, cores: readonly CldrCore[], claims: PluralClaims = readPluralClaims()): Map<string, string> {
  const source = readRegistrySource(yamlText);
  const [core] = cores;
  if (core === undefined) throw new Error('generate needs the pinned cldr-core');
  return new Map([
    [DATA_MODULE, generateDataModule(source, core)],
    [FORMAT_MODULE, generateFormatModule(source, cores, claims)],
  ]);
}

function main(): void {
  const check = process.argv.includes('--check');
  const cores = readCldrCores();
  const [core] = cores;
  if (core === undefined) throw new Error('CLDR_RELEASES lists no cldr-core');
  const snapshotVersion = (JSON.parse(readFileSync(CLDR_SNAPSHOT, 'utf8')) as { version: string }).version;
  if (snapshotVersion !== core.version) {
    throw new Error(`cldr-core is ${core.version}, the probe judged against CLDR ${snapshotVersion}; pin them together`);
  }
  const modules = generate(readFileSync(REGISTRY_YAML, 'utf8'), cores);
  const stale: string[] = [];
  for (const [file, content] of modules) {
    if (check) {
      let committed: string | undefined;
      try {
        committed = readFileSync(file, 'utf8');
      } catch {
        committed = undefined;
      }
      if (committed !== content) stale.push(path.relative(packageRoot, file));
    } else {
      writeFileSync(file, content);
      process.stdout.write(`wrote ${path.relative(packageRoot, file)} (${Buffer.byteLength(content)} bytes)\n`);
    }
  }
  if (stale.length > 0) {
    process.stderr.write(
      `${stale.join(', ')} ${stale.length === 1 ? 'is' : 'are'} stale against registry/languages.yaml and registry/probe/; ` +
        'run `pnpm -C packages/i18n registry:build` and commit the result\n',
    );
    process.exitCode = 1;
  }
}

if (path.resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}
