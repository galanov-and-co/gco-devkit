/**
 * CLDR as the probe's oracle: what cldr-json resolves for a registry code.
 *
 * `<dir>` holds the unpacked cldr-json packages cldr-core, cldr-numbers-full,
 * cldr-dates-full and cldr-misc-full, one directory each, at the version the
 * judging Node's ICU carries (48.0.0 for Node 26.5.0's ICU 78.3). Files are read
 * lazily, so a fixture directory needs only the files the question it asks
 * reads.
 *
 * Ported from the Phase 3 S4 probe (gco-devkit `spike/i18n-probe` at cdb54211,
 * `spike/probe/probe-intl.mjs`), display names dropped.
 */

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import type { DataSet } from '../registry/source.ts';

type Json = Readonly<Record<string, unknown>>;

/** `value[k1][k2]...`, throwing like plain property access where an intermediate is not an object. */
function at(value: unknown, ...keys: readonly string[]): unknown {
  let node = value;
  for (const key of keys) {
    if (typeof node !== 'object' || node === null) throw new TypeError(`cannot read '${key}' of ${String(node)}`);
    node = (node as Json)[key];
  }
  return node;
}

/** `value?.[key]`: undefined where `value` is not an object. */
function optional(value: unknown, key: string): unknown {
  return typeof value === 'object' && value !== null ? (value as Json)[key] : undefined;
}

/** One Gregorian month-name width in one context: month number (1–12) to name. */
type MonthNames = Record<string, string>;

export interface CldrLocaleData {
  /** The cldr-json locale the code read, after CLDR's languageAlias (`kmr` reads `ku`). */
  readonly cldrLocale: string;
  readonly digits: readonly string[];
  readonly symbols: { readonly decimal: string; readonly group: string };
  readonly pattern: string;
  readonly longDate: {
    readonly pattern: string;
    readonly era: string;
    readonly wide: string;
    readonly abbreviated: string;
    readonly standWide: string;
    readonly standAbbreviated: string;
  };
  /** Every Gregorian month name the month-name rule reads (decisions.md PD-52). */
  readonly months: readonly MonthNames[];
  readonly day: { readonly long: readonly string[]; readonly short: readonly string[]; readonly narrow: readonly string[] };
  readonly list: Readonly<Record<string, string>>;
  readonly exemplars: readonly string[];
}

export interface Cldr {
  readonly version: string;
  /** The code's cardinal plural rules, or `null` where they resolve to root's (`other` only). */
  pluralRules(code: string): Readonly<Record<string, string>> | null;
  /** The locale the code reads under, after CLDR's languageAlias, or `null` when CLDR has none. */
  localeName(code: string): string | null;
  /** The code's resolved data, or `null` when CLDR has no locale for it (`no-locale`). */
  locale(code: string): CldrLocaleData | null;
  /** Only the month names, for the month-name rule; `null` when CLDR has no locale. */
  months(code: string): readonly MonthNames[] | null;
  readonly root: CldrLocaleData;
}

/** Reads a CLDR UnicodeSet such as "[a á b {ch} c-e]" into its strings. */
export function unicodeSet(source: string): string[] {
  const items: string[] = [];
  const body = [...source.trim().replace(/^\[/, '').replace(/\]$/, '')];
  for (let i = 0; i < body.length; i++) {
    let ch = body[i] ?? '';
    if (/\s/.test(ch)) continue;
    if (ch === '{') {
      let str = '';
      while (++i < body.length && body[i] !== '}') str += body[i] === '\\' ? (body[++i] ?? '') : (body[i] ?? '');
      items.push(str);
      continue;
    }
    if (ch === '\\') {
      ch = body[++i] ?? '';
      const hex = body.slice(i + 1, i + 5).join('');
      if (ch === 'u' && /^[0-9a-fA-F]{4}$/.test(hex)) {
        ch = String.fromCodePoint(parseInt(hex, 16));
        i += 4;
      }
    }
    if (body[i + 1] === '-' && i + 2 < body.length) {
      let end = body[i + 2] ?? '';
      if (end === '\\') end = body[i + 3] ?? '';
      const from = ch.codePointAt(0) ?? 0;
      const to = end.codePointAt(0) ?? 0;
      if (to > from && to - from < 2000) {
        for (let cp = from; cp <= to; cp++) items.push(String.fromCodePoint(cp));
        i += body[i + 2] === '\\' ? 3 : 2;
        continue;
      }
    }
    items.push(ch);
  }
  return [...new Set(items)];
}

export function loadCldr(dir: string): Cldr {
  const read = (...parts: string[]): Json => JSON.parse(readFileSync(path.join(dir, ...parts), 'utf8')) as Json;
  const once = <T>(make: () => T): (() => T) => {
    let value: { v: T } | undefined;
    return () => (value ??= { v: make() }).v;
  };
  const version = (read('cldr-core', 'package.json') as { version: string }).version;
  const mains = once(() => new Set(readdirSync(path.join(dir, 'cldr-misc-full', 'main'))));
  const plurals = once(() => at(read('cldr-core', 'supplemental', 'plurals.json'), 'supplemental', 'plurals-type-cardinal') as Json);
  const numberingSystems = once(
    () => at(read('cldr-core', 'supplemental', 'numberingSystems.json'), 'supplemental', 'numberingSystems') as Json,
  );
  const aliases = once(
    () => at(read('cldr-core', 'supplemental', 'aliases.json'), 'supplemental', 'metadata', 'alias', 'languageAlias') as Json,
  );
  const alias = (code: string): string => (optional(aliases()[code], '_replacement') as string | undefined) ?? code;

  // A registry code reads CLDR's data under its own name, or under CLDR's languageAlias replacement
  // (kmr -> ku). Plural rules are keyed by language, so they also fall back to the base language; a locale with
  // no rules there resolves to root's (`other` only).
  const pluralRules = (code: string): Readonly<Record<string, string>> | null => {
    const base = code.split('-')[0] ?? code;
    for (const key of [code, alias(code), base, alias(base)]) {
      const rules = plurals()[key] as Readonly<Record<string, string>> | undefined;
      if (rules) return rules;
    }
    return null;
  };
  const localeName = (code: string): string | null => {
    const name = mains().has(code) ? code : alias(code);
    return mains().has(name) ? name : null;
  };
  const gregorian = (name: string): Json =>
    at(read('cldr-dates-full', 'main', name, 'ca-gregorian.json'), 'main', name, 'dates', 'calendars', 'gregorian') as Json;
  const monthsOf = (greg: Json): MonthNames[] => {
    const g = greg['months'];
    return [at(g, 'format', 'wide'), at(g, 'format', 'abbreviated'), at(g, 'stand-alone', 'wide'), at(g, 'stand-alone', 'abbreviated')] as MonthNames[];
  };

  const cache = new Map<string, CldrLocaleData | null>();
  const locale = (code: string): CldrLocaleData | null => {
    if (cache.has(code)) return cache.get(code) ?? null;
    const name = code === 'und' ? 'und' : localeName(code);
    let data: CldrLocaleData | null = null;
    if (name !== null) {
      const n = at(read('cldr-numbers-full', 'main', name, 'numbers.json'), 'main', name, 'numbers') as Json;
      const greg = gregorian(name);
      const g = greg['months'];
      const fields = at(read('cldr-dates-full', 'main', name, 'dateFields.json'), 'main', name, 'dates', 'fields') as Json;
      const lists = at(read('cldr-misc-full', 'main', name, 'listPatterns.json'), 'main', name, 'listPatterns', 'listPattern-type-standard') as Json;
      const chars = at(read('cldr-misc-full', 'main', name, 'characters.json'), 'main', name, 'characters', 'exemplarCharacters') as string;
      const ns = n['defaultNumberingSystem'] as string;
      const future = (key: string): string[] =>
        Object.values((optional(fields[key], 'relativeTime-type-future') as Record<string, string> | undefined) ?? {});
      data = {
        cldrLocale: name,
        digits: [...(at(numberingSystems(), ns, '_digits') as string)],
        symbols: n[`symbols-numberSystem-${ns}`] as { decimal: string; group: string },
        pattern: at(n, `decimalFormats-numberSystem-${ns}`, 'standard') as string,
        longDate: {
          pattern: at(greg, 'dateFormats', 'long') as string,
          era: at(greg, 'eras', 'eraAbbr', '1') as string,
          wide: at(g, 'format', 'wide', '1') as string,
          abbreviated: at(g, 'format', 'abbreviated', '1') as string,
          standWide: at(g, 'stand-alone', 'wide', '1') as string,
          standAbbreviated: at(g, 'stand-alone', 'abbreviated', '1') as string,
        },
        months: monthsOf(greg),
        day: { long: future('day'), short: future('day-short'), narrow: future('day-narrow') },
        list: lists as Record<string, string>,
        exemplars: unicodeSet(chars),
      };
    }
    cache.set(code, data);
    return data;
  };
  const months = (code: string): MonthNames[] | null => {
    const name = localeName(code);
    return name === null ? null : monthsOf(gregorian(name));
  };
  return {
    version,
    pluralRules,
    localeName,
    locale,
    months,
    get root() {
      const root = locale('und');
      if (root === null) throw new Error(`CLDR at ${dir} has no root locale`);
      return root;
    },
  };
}

/**
 * What the judge and the `cldr` writer read from CLDR for the registry's codes, as one JSON document. The
 * registry commits it (`registry/probe/cldr.json`), so the tests judge a live engine and re-derive `cldr` and
 * `plurals` without the 160 MB of cldr-json the probe reads it from.
 */
export interface CldrSnapshot {
  readonly version: string;
  readonly root: CldrLocaleData;
  readonly codes: Readonly<
    Record<
      string,
      {
        readonly localeName: string | null;
        readonly pluralRules: Readonly<Record<string, string>> | null;
        readonly locale: CldrLocaleData | null;
      }
    >
  >;
}

export function snapshotCldr(cldr: Cldr, codes: readonly string[]): CldrSnapshot {
  return {
    version: cldr.version,
    root: cldr.root,
    codes: Object.fromEntries(
      codes.map((code) => [
        code,
        { localeName: cldr.localeName(code), pluralRules: cldr.pluralRules(code), locale: cldr.locale(code) },
      ]),
    ),
  };
}

/** A {@link Cldr} over a snapshot. A code the snapshot does not hold throws: it was taken for other codes. */
export function cldrFromSnapshot(snapshot: CldrSnapshot): Cldr {
  const entry = (code: string): CldrSnapshot['codes'][string] => {
    const found = snapshot.codes[code];
    if (found === undefined) throw new Error(`the CLDR snapshot holds no entry for ${code}; re-take it with registry:probe`);
    return found;
  };
  return {
    version: snapshot.version,
    pluralRules: (code) => entry(code).pluralRules,
    localeName: (code) => entry(code).localeName,
    locale: (code) => (code === 'und' ? snapshot.root : entry(code).locale),
    months: (code) => entry(code).locale?.months ?? null,
    root: snapshot.root,
  };
}

/** Root's month placeholder: CLDR 48 root names January `M01`. */
const MONTH_PLACEHOLDER = /^M\d\d$/;

/**
 * `cldr.<set>` per decisions.md PD-52 ("Two layers"): false for every set
 * where CLDR has no locale for the code; `date` false also where any
 * Gregorian month name CLDR resolves for it, wide or abbreviated, format or
 * stand-alone, is root's `M\d\d` placeholder; true otherwise, root-equal data
 * included. Narrow names are not read: root's are the digits 1–12.
 */
export function cldrFlags(cldr: Cldr, code: string): Record<DataSet, boolean> {
  const months = cldr.months(code);
  if (months === null) return { plural: false, number: false, date: false, relativeTime: false, list: false };
  const placeholder = months.some((names) => Object.values(names).some((name) => MONTH_PLACEHOLDER.test(name)));
  return { plural: true, number: true, date: !placeholder, relativeTime: true, list: true };
}

/**
 * `plurals: other` where CLDR has no locale for the code, or has one but no plural rules for its language, so
 * they resolve to root's `other` (decisions.md PD-52: the 40 and the 25, which engines print as en-US). A
 * language whose own CLDR rules have `other` only (`ja`, `zh`) keeps `cldr`: engines print its rules.
 */
export function pluralsOf(cldr: Cldr, code: string): 'cldr' | 'other' {
  return cldr.localeName(code) === null || cldr.pluralRules(code) === null ? 'other' : 'cldr';
}

/** Whether `dir` looks like the unpacked cldr-json packages this module reads. */
export function isCldrDir(dir: string): boolean {
  return existsSync(path.join(dir, 'cldr-core', 'package.json'));
}
