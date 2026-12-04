/**
 * Judging an engine's raw probe output against CLDR (decisions.md PD-52, PD-139, PD-141).
 *
 * A set is usable for a language when the engine claims the language for that API (`supportedLocalesOf`,
 * `lookup`) and its output equals what CLDR resolves for that language and set, inheritance from root included.
 * The claim is necessary, never sufficient: an engine formats a language it does not claim with its default
 * locale, which follows the host, so that output is no property of the engine. A set the engine claims can follow
 * the host too (workerd prints `ak`'s US dollar as `$` under an English default and `US$` under an Arabic one), so
 * the engine is probed under a second default locale and a claimed set whose output differs between the two runs
 * is judged as an unclaimed one.
 *
 * - `hostDefault`: the engine does not claim the language for the API, or its output for the set moves with the
 *   default locale (not usable); judged first, whatever it printed.
 * - `own`: CLDR has data that differs from root's, and the output matches it (usable).
 * - `cldrRoot`: CLDR has the locale, its resolved data for the set equals root's, and the output matches (usable).
 * - `rootFallback`: CLDR has non-root data, and the engine printed root's (not usable).
 * - `noLocale`: CLDR has no locale for the language (not usable).
 * - `mismatch`: the output is neither the language's data nor root's (not usable).
 *
 * A format-data set (number, date, relativeTime, list) the pinned FormatJS claims for the language must also print
 * what FormatJS prints on the same sample, else it is `mismatch`: such a set then formats through FormatJS in that
 * engine, so every runtime prints one CLDR release for it (decisions.md decision 83). FormatJS prints only the
 * Gregorian calendar, so the date set of a language whose date locale writes dates in another calendar
 * (`DATE_CALENDARS`) is judged against CLDR alone, and keeps the engine's calendar where its Gregorian sample matches.
 *
 * What "the output matches" means per set:
 *
 * - plural: `select` on CLDR's `@integer` samples returns each sample's category.
 * - number: `format(1234567.891)` equals the string built from CLDR's default numbering system's digits,
 *   symbols and grouping, so a language printing Latin digits where CLDR gives native ones is caught.
 * - date: a long Gregorian date equals CLDR's long pattern filled in for 2026-01-15 (root's is "2026 M01 15").
 * - relativeTime: `format(3, "day")`, long style, equals a CLDR future-day pattern in the default digits.
 * - list: two and three items equal CLDR's standard list pattern (root's is "{0}, {1}").
 * - collator: the sort order equals the reference engine's (Node's full ICU). A reference equal to root order
 *   (`en`'s) means CLDR has no tailoring these strings show. For a language the reference does not claim
 *   (`yue-Hant`: Node claims neither it nor `yue` for collation) there is no reference order, so root order is
 *   expected: an engine that claims such a language and sorts it by its own tailoring reads `mismatch`.
 *
 * Ported from the Phase 3 S4 probe (`spike/probe/probe-intl.mjs` at cdb54211).
 */

import type { CapabilitySet } from '../registry/source.ts';
import { CAPABILITY_SETS } from '../registry/source.ts';
import type { Cldr, CldrLocaleData } from './cldr.ts';
import type { ProbeInput, RawProbe } from './probe-intl.ts';

export type Verdict = 'hostDefault' | 'own' | 'cldrRoot' | 'rootFallback' | 'noLocale' | 'mismatch';

export const USABLE: ReadonlySet<Verdict> = new Set<Verdict>(['own', 'cldrRoot']);

export interface Judgement {
  readonly verdict: Verdict;
  /** What the engine printed and what CLDR expects, for a verdict that is not `own`. */
  readonly detail?: unknown;
}

export type Judged = Readonly<Record<string, Readonly<Record<CapabilitySet, Judgement>>>>;

/** Registry codes CLDR has no locale for are sorted on these Latin letters (root's exemplar set is empty). */
const LATIN = [...'abcdefghijklmnopqrstuvwxyzáàâäãåæçčéèêëěğíìîïıłñňóòôöõøœřśšßţúùûüůýÿžʼ'];
/** Exemplar sets up to this size are sorted with every exemplar pair; larger ones with three followers. */
const PAIRWISE_LIMIT = 120;
/** Samples for a language whose plural rules are root's (`other` only). */
const ROOT_PLURAL_SAMPLES = [0, 1, 2, 3, 5, 11, 21, 100, 1000000];

/** CLDR's own `@integer` samples per category; "~" ranges give both ends, "…" is dropped. */
export function pluralSamples(rules: Readonly<Record<string, string>> | null): [number, string][] {
  const samples: [number, string][] = [];
  for (const [key, rule] of Object.entries(rules ?? {})) {
    const category = key.replace('pluralRule-count-', '');
    const m = /@integer([^@]*)/.exec(rule);
    if (!m) continue;
    for (const part of (m[1] ?? '').split(',')) {
      for (const n of part.trim().split('~')) if (/^\d+$/.test(n)) samples.push([Number(n), category]);
    }
  }
  return samples.sort((a, b) => a[0] - b[0]);
}

export function expectedNumber(v: CldrLocaleData): string {
  const [intPattern = ''] = (v.pattern.split(';')[0] ?? '').split('.');
  const groups = intPattern.split(',');
  const primary = groups.length > 1 ? (groups[groups.length - 1] ?? '').length : 0;
  const secondary = groups.length > 2 ? (groups[groups.length - 2] ?? '').length : primary;
  let int = '1234567';
  let grouped = int;
  if (primary) {
    grouped = int.slice(-primary);
    int = int.slice(0, -primary);
    while (int.length) {
      grouped = `${int.slice(-secondary)}${v.symbols.group}${grouped}`;
      int = int.slice(0, -secondary);
    }
  }
  return `${grouped}${v.symbols.decimal}891`.replace(/[0-9]/g, (x) => v.digits[Number(x)] ?? x);
}

/**
 * CLDR's long Gregorian date pattern filled in for 2026-01-15 in the default numbering system's digits. The
 * patterns in CLDR 48 use only G, y, M/MMM/MMMM, L/LLL/LLLL, d/dd and quoted literals.
 */
export function expectedDate(v: CldrLocaleData): string {
  const x = v.longDate;
  const num = (s: string): string => s.replace(/[0-9]/g, (n) => v.digits[Number(n)] ?? n);
  const field: Record<string, string> = {
    G: x.era,
    GG: x.era,
    GGG: x.era,
    y: num('2026'),
    yyyy: num('2026'),
    yy: num('26'),
    d: num('15'),
    dd: num('15'),
    M: num('1'),
    MM: num('01'),
    MMM: x.abbreviated,
    MMMM: x.wide,
    L: num('1'),
    LL: num('01'),
    LLL: x.standAbbreviated,
    LLLL: x.standWide,
  };
  let out = '';
  for (const m of x.pattern.matchAll(/'((?:[^']|'')*)'|([A-Za-z])\2*|[^A-Za-z']+/g)) {
    if (m[1] !== undefined) out += m[1] === '' ? "'" : m[1].replace(/''/g, "'");
    else if (m[2]) {
      const value = field[m[0]];
      if (value === undefined) throw new Error(`date pattern letter ${m[0]} in ${x.pattern}`);
      out += value;
    } else out += m[0];
  }
  return out;
}

function listOut(p: Readonly<Record<string, string>>): [string, string] {
  const two = p['2'] ?? '';
  const start = p['start'] ?? '';
  const end = p['end'] ?? '';
  return [
    two.replace('{0}', 'A').replace('{1}', 'B'),
    start.replace('{0}', 'A').replace('{1}', end.replace('{0}', 'B').replace('{1}', 'C')),
  ];
}

/** `holds`: the engine claims the set and its output does not move with the default locale. */
function verdictOf(holds: boolean, v: CldrLocaleData | null, ownData: boolean, matches: boolean, isRoot: boolean): Verdict {
  if (!holds) return 'hostDefault';
  if (!v) return 'noLocale';
  if (ownData) return matches ? 'own' : isRoot ? 'rootFallback' : 'mismatch';
  return matches ? 'cldrRoot' : 'mismatch';
}

/**
 * The per-code probe inputs: plural samples from CLDR's rules, and the collation sort set (the language's
 * exemplars, one letter of every registry script, and exemplar pairs).
 */
export function buildInputs(
  codes: readonly string[],
  scripts: Readonly<Record<string, string>>,
  cldr: Cldr,
): { inputs: Record<string, ProbeInput>; crossScript: string[] } {
  // One letter of every registry script: the first single-letter exemplar of the first registry language (in
  // registry order) that writes the script and has a CLDR locale.
  const crossScript: string[] = [];
  const seen = new Set<string>();
  for (const c of codes) {
    const script = scripts[c];
    const v = cldr.locale(c);
    if (!script || seen.has(script) || !v) continue;
    const letter = v.exemplars.find((x) => [...x].length === 1 && /\p{L}/u.test(x));
    if (letter) {
      seen.add(script);
      crossScript.push(letter);
    }
  }
  const inputs: Record<string, ProbeInput> = {};
  for (const c of codes) {
    const v = cldr.locale(c);
    const samples = pluralSamples(cldr.pluralRules(c));
    const exemplars = v ? v.exemplars : LATIN;
    const n = exemplars.length;
    inputs[c] = {
      collation: {
        letters: [...new Set([...exemplars, ...crossScript])],
        exemplars,
        followers:
          n <= PAIRWISE_LIMIT
            ? exemplars
            : [...new Set([exemplars[0] ?? '', exemplars[Math.floor(n / 2)] ?? '', exemplars[n - 1] ?? ''])],
      },
      pluralSamples: samples.some(([, cat]) => cat !== 'other') ? samples.map(([s]) => s) : ROOT_PLURAL_SAMPLES,
    };
  }
  return { inputs, crossScript };
}

/** What `judge` holds an engine's raw output to. */
export interface JudgeOptions {
  /** The CLDR the verdicts are judged against. */
  readonly cldr: Cldr;
  /**
   * Node's own raw output on the same inputs: its collation order is CLDR's, since Node's full ICU carries the CLDR
   * the judging data comes from.
   */
  readonly reference: RawProbe;
  /**
   * The same engine build's raw output under a second default locale; without it no set is judged for moving with
   * the default. The second default must be of another language: two regions of one language (`ar-SA` and `ar-EG`)
   * print mostly the same.
   */
  readonly second?: RawProbe;
  /** The pinned FormatJS's raw output on the same inputs (`runFormatjs`); without it no set is held to it. */
  readonly formatjs?: RawProbe;
  /** The codes whose date set is not held to `formatjs`, whose date locale `DATE_CALENDARS` names; none by default. */
  readonly calendarDates?: ReadonlySet<string>;
}

/** Judge `raw` for every code. */
export function judge(raw: RawProbe, codes: readonly string[], options: JudgeOptions): Judged {
  const { cldr, reference, second, formatjs, calendarDates = new Set<string>() } = options;
  const languageOf = (tag: string): string => (tag.split('-')[0] ?? tag).toLowerCase();
  if (second !== undefined && languageOf(second.defaultLocale) === languageOf(raw.defaultLocale)) {
    throw new Error(
      `the runs had the default locales ${raw.defaultLocale} and ${second.defaultLocale}, one language; the second run must start under another`,
    );
  }
  const root = cldr.root;
  const rootNumber = expectedNumber(root);
  const rootList = listOut(root.list);
  const rootDate = expectedDate(root);
  // Root's long date is "y MMMM d" with month "M01". Root's pattern in any digits is root's output, which tells
  // `rootFallback` from `mismatch`; a date matches only as CLDR's string in the language's default digits.
  const isRootDate = (s: string): boolean => new RegExp(`^${rootDate.replace(/[0-9]+/g, '\\p{Nd}+')}$`, 'u').test(s);
  // Root's day pattern is "+{0} d". Root's pattern in any digits is root's output; it matches a language whose
  // data is root's only in that language's default digits (Node prints `mni-Mtei` in `mni`'s Bengali ones).
  const rootPatterns = new Set([...root.day.long, ...root.day.short, ...root.day.narrow]);
  const isRootDay = (s: string): boolean =>
    [...rootPatterns].some((p) => new RegExp(`^${p.replace(/[+]/g, '\\+').replace('{0}', '\\p{Nd}+')}$`, 'u').test(s));
  // V8 prints U+0020 where CLDR 48's date patterns have U+202F, so the date comparison folds U+202F on both sides.
  const fold = (x: string): string => x.replace(/\u202F/g, ' ');

  const out: Record<string, Record<CapabilitySet, Judgement>> = {};
  for (const c of codes) {
    const r = raw.languages[c];
    const ref = reference.languages[c];
    if (!r || !ref) throw new Error(`no raw output for ${c}`);
    const v = cldr.locale(c);
    const row = {} as Record<CapabilitySet, Judgement>;
    const other = second?.languages[c];
    if (second !== undefined && other === undefined) throw new Error(`no raw output for ${c} under ${second.defaultLocale}`);
    /** Whether the engine claims the set and prints the same for it under both default locales. */
    const holds = (set: CapabilitySet): boolean => {
      if (!r[set].claimed) return false;
      if (other === undefined) return true;
      if (r[set].host === undefined || other[set].host === undefined) throw new Error(`no host sample for ${c}.${set}`);
      return r[set].host === other[set].host;
    };
    const fj = formatjs?.languages[c];
    if (formatjs !== undefined && fj === undefined) throw new Error(`no FormatJS output for ${c}`);
    /** Whether the engine prints `printed` as the pinned FormatJS prints `asFormatjs`, where FormatJS claims the set. */
    const agrees = (set: 'number' | 'date' | 'relativeTime' | 'list', printed: string, asFormatjs: string): boolean =>
      fj === undefined || !fj[set].claimed || (set === 'date' && calendarDates.has(c)) || printed === asFormatjs;

    {
      const samples = pluralSamples(cldr.pluralRules(c));
      const ownData = samples.some(([, cat]) => cat !== 'other');
      const expected = ownData ? samples.map(([, cat]) => cat) : ROOT_PLURAL_SAMPLES.map(() => 'other');
      const matches = expected.every((cat, i) => r.plural.select[i] === cat);
      const isRoot = r.plural.select.every((x) => x === 'other');
      row.plural = { verdict: verdictOf(holds('plural'), v, ownData, matches, isRoot), detail: r.plural.categories.join(' ') };
    }
    {
      const e = v ? expectedNumber(v) : '';
      row.number = {
        verdict: verdictOf(
          holds('number'),
          v,
          v !== null && e !== rootNumber,
          r.number.out === e && agrees('number', r.number.out, fj?.number.out ?? ''),
          r.number.out === rootNumber,
        ),
        detail: { out: r.number.out, cldr: e },
      };
    }
    {
      const e = v ? expectedDate(v) : '';
      row.date = {
        verdict: verdictOf(
          holds('date'),
          v,
          v !== null && e !== rootDate,
          v !== null && fold(r.date.out) === fold(e) && agrees('date', fold(r.date.out), fold(fj?.date.out ?? '')),
          isRootDate(r.date.out),
        ),
        detail: { out: r.date.out, cldr: e },
      };
    }
    {
      // Long style decides.
      const own = v ? v.day.long.filter((p) => !rootPatterns.has(p)) : [];
      const fill = (p: string): string => p.replace('{0}', v?.digits[3] ?? '3');
      const matches =
        (own.length ? own : [...rootPatterns]).map(fill).includes(r.relativeTime.out) &&
        agrees('relativeTime', r.relativeTime.out, fj?.relativeTime.out ?? '');
      row.relativeTime = {
        verdict: verdictOf(holds('relativeTime'), v, own.length > 0, matches, isRootDay(r.relativeTime.out)),
        detail: { out: r.relativeTime.out, short: r.relativeTime.short, narrow: r.relativeTime.narrow },
      };
    }
    {
      const e = v ? listOut(v.list) : (['', ''] as [string, string]);
      const ownData = v !== null && (e[0] !== rootList[0] || e[1] !== rootList[1]);
      // ICU writes Hebrew "ו" as "ו-" before a non-Hebrew item (ListFormatter's contextual rule, which the CLDR
      // pattern cannot carry), so "A ו-B" is Hebrew's own pattern applied to Latin items. The pattern filled in
      // as it stands, "A וB", is a mismatch: FormatJS printed it before intl-listformat 8.4.0, and it is what the
      // detail's `cldr` shows.
      const icu = (x: string): string => (v?.cldrLocale === 'he' ? x.replace(/ ו(?=[A-Z])/g, ' ו-') : x);
      const matches =
        v !== null &&
        r.list.out[0] === icu(e[0]) &&
        r.list.out[1] === icu(e[1]) &&
        agrees('list', r.list.out.join('\n'), fj?.list.out.join('\n') ?? '');
      const isRoot = r.list.out[0] === rootList[0] && r.list.out[1] === rootList[1];
      row.list = { verdict: verdictOf(holds('list'), v, ownData, matches, isRoot), detail: { out: r.list.out, cldr: e } };
    }
    {
      // For a language the reference does not claim there is no reference order: the order it printed is its
      // default locale's. Root order is expected instead (decisions.md PD-06).
      const ownData = ref.collator.claimed && ref.collator.order !== ref.collator.rootOrder;
      const e = r.collator;
      const matches = ownData ? e.order === ref.collator.order : e.order === e.rootOrder;
      row.collator = {
        verdict: verdictOf(holds('collator'), v, ownData, matches, e.order === e.rootOrder),
        detail: e.order === e.rootOrder ? 'root order' : 'another order',
      };
    }
    out[c] = row;
  }
  return out;
}

/** Usable (own or cldrRoot) per code and set: the registry's `capabilities.<engine>` row. */
export function usableFlags(judged: Judged): Record<string, Record<CapabilitySet, boolean>> {
  const out: Record<string, Record<CapabilitySet, boolean>> = {};
  for (const [code, row] of Object.entries(judged)) {
    const flags = {} as Record<CapabilitySet, boolean>;
    for (const set of CAPABILITY_SETS) flags[set] = USABLE.has(row[set].verdict);
    out[code] = flags;
  }
  return out;
}

/** Per set: how many codes got each verdict. */
export function verdictCounts(judged: Judged): Record<CapabilitySet, Record<Verdict, number>> {
  const out = {} as Record<CapabilitySet, Record<Verdict, number>>;
  for (const set of CAPABILITY_SETS) {
    const counts: Record<Verdict, number> = { hostDefault: 0, own: 0, cldrRoot: 0, rootFallback: 0, noLocale: 0, mismatch: 0 };
    for (const row of Object.values(judged)) counts[row[set].verdict]++;
    out[set] = counts;
  }
  return out;
}
