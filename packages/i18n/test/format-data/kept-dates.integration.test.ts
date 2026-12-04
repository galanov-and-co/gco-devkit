/**
 * A Worker's add-on languages print every kept option set as 3.1.0 did: `writeFormatData`'s workerd
 * date data, kept to `KEPT_DATE_OPTIONS`, with no time-zone data, against each language's whole data with FormatJS's
 * golden time-zone data (`kept-dates-reference-child.ts`), in the narrow cases of `kept-dates-cases.ts`. Outside UTC
 * the one difference is the zone's name, which is the engine's offset label in the Worker. In production the shapes
 * products write (`PRODUCT_SHAPES`), kept or through `keptFallback`, must not differ from 3.1.0 in what `changed`
 * lists. One test per group of languages, each in its own reference process, as each takes seconds.
 */
import { DateTimeFormat } from '@formatjs/intl-datetimeformat';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { runWithInputFile, writeFormatData } from '../../src/build/format-data.js';
import { formatDataSets } from '../../src/registry/format-data-sets.js';
import { LANGUAGES } from '../../src/registry/languages.js';
import { getDateTimeFormat } from '../../src/shared/format/date.js';
import { KEPT_DATE_OPTIONS, dateFields, isKeptDateShape, keptFallback } from '../../src/shared/format/kept-dates.js';
import { dropFormatData, registerFormatData } from '../../src/shared/format-data.js';
import type { FormatData } from '../../src/shared/format-data.js';
import { toLocaleTag } from '../../src/shared/locale.js';
import { WALK_TIMEOUT_MS } from '../timeouts.ts';
import { PRODUCT_SHAPES, fieldsPrinted, keptCases, partsPrinted, printed, shapeCases } from './kept-dates-cases.ts';
import type { KeptCase } from './kept-dates-cases.ts';

const CHILD = fileURLToPath(new URL('./kept-dates-reference-child.ts', import.meta.url));
/** The languages whose date set formats through FormatJS in a Worker: 105. */
const CODES = LANGUAGES.map((l) => l.code).filter((code) => formatDataSets(code, 'workerd').includes('date'));
/** Languages per test: each took 1.4–1.7 s on a 10-core machine, and up to 8.7 s at a load average of 32. */
const GROUP = 17;
const GROUPS = Array.from({ length: Math.ceil(CODES.length / GROUP) }, (_, index) => CODES.slice(index * GROUP, (index + 1) * GROUP));
/**
 * Formatted at every instant in every zone: Armenian, Nepali digits, and Pashto, right to left. A Worker formats a
 * zone's wall time as UTC whatever the language, so the other languages' patterns are tried in UTC; `keptCases`'s
 * wide cases format every language in every zone.
 */
const DEEP = ['hy', 'ne', 'ps'];

const dir = mkdtempSync(path.join(tmpdir(), 'i18n-kept-dates-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
beforeAll(() => {
  expect(CODES).toHaveLength(105);
  expect(writeFormatData(CODES, 'workerd', dir)).toHaveLength(CODES.length);
}, WALK_TIMEOUT_MS);

interface Compared {
  cases: KeptCase[];
  worker: { text: string; labels: string[] }[];
  reference: string[];
}

/** `codes`' cases, as a Worker prints them, one language loaded at a time, and as the reference process does. */
function compare(codes: readonly string[], deep: readonly string[]): Compared {
  const worker = codes.flatMap((code) => {
    const data = JSON.parse(readFileSync(path.join(dir, `${code}.json`), 'utf8')) as FormatData;
    registerFormatData(code, { date: data.date ?? [] }, { date: DateTimeFormat });
    // No time-zone data loaded: `tzData` holds only the `Etc/GMT±N` zones FormatJS 8.2.2 starts with.
    expect(Object.keys((DateTimeFormat as unknown as { tzData: object }).tzData).filter((zone) => !/^Etc\/GMT[+-]\d{1,2}$/u.test(zone))).toEqual([]);
    const printings = keptCases([code], KEPT_DATE_OPTIONS, deep).map((c) => printed(getDateTimeFormat(toLocaleTag(c.code), { ...c.options, timeZone: c.zone }), c));
    dropFormatData(code);
    return printings;
  });
  const reference = JSON.parse(runWithInputFile(CHILD, { codes, deep, wide: false }, WALK_TIMEOUT_MS)) as string[];
  return { cases: keptCases(codes, KEPT_DATE_OPTIONS, deep), worker, reference };
}

/** `codes`' data as `catalogFor` registers it: kept to `KEPT_DATE_OPTIONS`, other option sets printing `keptFallback`'s. */
function registerKept(code: string): void {
  const data = JSON.parse(readFileSync(path.join(dir, `${code}.json`), 'utf8')) as FormatData;
  registerFormatData(code, { date: data.date ?? [] }, { date: DateTimeFormat }, { keptDates: true });
}

/** What each of `shapes` prints in `codes` in production, in UTC, part by part, and what it prints in the reference process. */
function partsOf(codes: readonly string[], shapes: readonly Intl.DateTimeFormatOptions[]): { cases: KeptCase[]; worker: Parts[]; reference: Parts[] } {
  const worker = codes.flatMap((code) => {
    registerKept(code);
    const parts = shapeCases([code], shapes).map((c) => partsPrinted(getDateTimeFormat(toLocaleTag(c.code), { ...c.options, timeZone: c.zone }), c));
    dropFormatData(code);
    return parts;
  });
  const reference = JSON.parse(runWithInputFile(CHILD, { codes, deep: [], wide: false, shapes }, WALK_TIMEOUT_MS)) as Parts[];
  return { cases: shapeCases(codes, shapes), worker, reference };
}
type Parts = [string, string][];

/** The value of `parts`' part of `type`. */
const valueOf = (parts: Parts | undefined, type: string): string | undefined => parts?.find(([t]) => t === type)?.[1];
/** How many digits `value` holds, in any script. */
const digitsIn = (value: string): number => [...value].filter((char) => /\p{Nd}/u.test(char)).length;

type Names = Record<string, unknown>;
const names = new Map<string, Names>();
/** `code`'s date data's names of the fields printed in words, by width: FormatJS prints them from these. */
function namesOf(code: string): Names {
  const known = names.get(code);
  if (known !== undefined) return known;
  const data = JSON.parse(readFileSync(path.join(dir, `${code}.json`), 'utf8')) as FormatData;
  const own = ((data.date ?? []) as { data: Names }[])[0]?.data ?? {};
  names.set(code, own);
  return own;
}
/** Each field printed in words, by its names' key in FormatJS's date data. */
const NAMED: Readonly<Record<string, string>> = { weekday: 'weekday', month: 'month', era: 'era', dayPeriod: 'dayPeriods' };
const WIDTHS = ['narrow', 'short', 'long'];
/** The field `dateStyle: 'full'` prints short, by language: everywhere else it prints the weekday and month long. */
const FULL_SHORT: Readonly<Record<string, string>> = { ak: 'weekday', wo: 'month' };
/** Whether `value` holds a letter: a field in words. */
const inWords = (value: string): boolean => /\p{L}/u.test(value);
/** The widest width whose names of `field` include `value`, as an index into `WIDTHS`; -1 for none (a number). */
function widthIn(own: Names, field: string, value: string): number {
  const byWidth = own[NAMED[field] ?? ''] as Record<string, Record<string, string> | string[]> | undefined;
  return Math.max(-1, ...WIDTHS.map((width, index) => (Object.values(byWidth?.[width] ?? {}).includes(value) ? index : -1)));
}

/**
 * What a shape printed in production differs from 3.1.0 in, of what it must not: a field it asks for that 3.1.0 printed
 * (the day period beside an hour it asks for included, the hour's own), a day period beside an hour it asks for where
 * 3.1.0 printed none or the reverse (the clock), a year 3.1.0 printed in four digits in fewer, and a field 3.1.0 printed
 * in words (weekday, month, era, day period) in a narrower width or as a number, by `own`'s names. Two exceptions: no
 * kept set asks for a long era, so it prints short; and where the fallback is `dateStyle: 'full'`, `ak` prints its
 * weekday short and `wo` its month.
 */
function changed(code: string, options: Intl.DateTimeFormatOptions, worker: Parts, reference: Parts, own: Names): string[] {
  const asked = new Set([...dateFields(options), ...(options.hour === undefined ? [] : ['dayPeriod'])]);
  const printed = new Set(worker.map(([type]) => type));
  const found = reference.filter(([type]) => asked.has(type) && !printed.has(type)).map(([type]) => `lacks ${type}`);
  const period = (parts: Parts): boolean => valueOf(parts, 'dayPeriod') !== undefined;
  if (options.hour !== undefined && period(worker) !== period(reference)) found.push(period(worker) ? 'adds a day period' : 'drops the day period');
  const [year, was] = [valueOf(worker, 'year'), valueOf(reference, 'year')];
  if (year !== undefined && was !== undefined && digitsIn(year) < digitsIn(was)) found.push(`year ${was} as ${year}`);
  const inWordsAsked = dateFields(options);
  for (const field of Object.keys(NAMED)) {
    const [now, was] = [valueOf(worker, field), valueOf(reference, field)];
    const fullShort = FULL_SHORT[code] === field && !isKeptDateShape(options) && keptFallback(options).dateStyle === 'full';
    if (!inWordsAsked.has(field) || (field === 'era' && options.era === 'long') || fullShort || now === undefined || was === undefined) continue;
    // A stand-alone form (a month alone) is not among the names: it counts as the width asked for.
    const asked = WIDTHS.indexOf(String((options as Record<string, unknown>)[field]));
    const [width, wasWidth] = [widthIn(own, field, now), widthIn(own, field, was)];
    if ((inWords(was) && !inWords(now)) || (width >= 0 && width < (wasWidth >= 0 ? wasWidth : asked))) found.push(`${field} ${was} as ${now}`);
  }
  return found;
}

/** The cases whose printing differs from the reference's, at most ten, each with both printings. */
function differing({ cases, worker, reference }: Compared, keep: (c: KeptCase) => boolean): string[] {
  expect(reference).toHaveLength(cases.length);
  expect(worker).toHaveLength(cases.length);
  const found: string[] = [];
  cases.forEach((c, index) => {
    if (!keep(c) || worker[index]?.text === reference[index] || found.length >= 10) return;
    found.push(`${c.code} ${JSON.stringify(c.options)} ${c.zone} ${String(c.at)}: ${String(worker[index]?.text)} ≠ ${String(reference[index])}`);
  });
  return found;
}

describe('every kept option set, in every add-on language', () => {
  it.each(GROUPS.map((codes) => [codes.join(' '), codes] as const))(
    'formats as 3.1.0 in UTC, zone names included: %s',
    (_, codes) => {
      expect(differing(compare(codes, []), (c) => c.zone === 'UTC')).toEqual([]);
    },
    WALK_TIMEOUT_MS,
  );
});

describe('every kept option set, in Armenian, Nepali and Pashto', () => {
  const labelFormats = new Map<string, Intl.DateTimeFormat>();
  /** The engine's offset label for `zone` at `at`: what the Worker prints in a zone name's place. */
  function offsetLabel(zone: string, at: number): string {
    const format = labelFormats.get(zone) ?? new Intl.DateTimeFormat('en-US', { timeZone: zone, timeZoneName: 'shortOffset' });
    labelFormats.set(zone, format);
    return format.formatToParts(at).find((part) => part.type === 'timeZoneName')?.value ?? '';
  }
  let compared: Compared = { cases: [], worker: [], reference: [] };
  beforeAll(() => {
    compared = compare(DEEP, DEEP);
  }, WALK_TIMEOUT_MS);

  it('formats as 3.1.0 in six other zones, around their transitions, and in ranges across them, but for the zone’s name', () => {
    expect(differing(compared, (c) => c.zone !== 'UTC')).toEqual([]);
  });

  it('prints the engine’s offset label wherever 3.1.0 printed a zone’s name outside UTC', () => {
    const wrong: string[] = [];
    compared.cases.forEach((c, index) => {
      if (c.zone === 'UTC') return;
      const expected = [offsetLabel(c.zone, c.at), ...(c.end === undefined ? [] : [offsetLabel(c.zone, c.end)])];
      for (const label of compared.worker[index]?.labels ?? []) if (!expected.includes(label) && wrong.length < 10) wrong.push(`${c.code} ${c.zone} ${label}`);
    });
    expect(wrong).toEqual([]);
    expect(compared.worker.filter((w, index) => compared.cases[index]?.zone !== 'UTC' && w.labels.length > 0).length).toBeGreaterThan(0);
  });
});

describe('the shapes products write, in production, in every add-on language, print every field they ask for that 3.1.0 printed, with a day period beside an hour where 3.1.0 printed one', () => {
  it('sweeps the 80 shapes products write, 28 of them kept', () => {
    expect(PRODUCT_SHAPES).toHaveLength(80);
    expect(PRODUCT_SHAPES.map((options, index) => (isKeptDateShape(options) ? index : -1)).filter((index) => index >= 0)).toEqual([
      0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 18, 23, 24, 25, 26, 31, 47, 49, 50, 62, 74,
    ]);
  });

  it.each(GROUPS.map((codes) => [codes.join(' '), codes] as const))(
    'the shapes products write: every field asked for, the clock’s day period, a four-digit year, each field in words in its width: %s',
    (_, codes) => {
      const { cases, worker, reference } = partsOf(codes, PRODUCT_SHAPES);
      expect(reference).toHaveLength(cases.length);
      expect(worker).toHaveLength(cases.length);
      const wrong: string[] = [];
      cases.forEach((c, index) => {
        const found = changed(c.code, c.options, worker[index] ?? [], reference[index] ?? [], namesOf(c.code));
        if (found.length > 0 && wrong.length < 10) wrong.push(`${c.code} ${JSON.stringify(c.options)} ${String(c.at)}: ${found.join(', ')}`);
      });
      expect(wrong).toEqual([]);
    },
    WALK_TIMEOUT_MS,
  );

  it.each(GROUPS.map((codes) => [codes.join(' '), codes] as const))(
    'each kept set prints the fields keptFallback chooses it by (dateFields): %s',
    (_, codes) => {
      const missing: string[] = [];
      for (const code of codes) {
        registerKept(code);
        for (const c of shapeCases([code], KEPT_DATE_OPTIONS)) {
          const printed = fieldsPrinted(getDateTimeFormat(toLocaleTag(code), { ...c.options, timeZone: c.zone }), c);
          const lacks = [...dateFields(c.options)].filter((field) => !printed.includes(field));
          if (lacks.length > 0 && missing.length < 10) missing.push(`${code} ${JSON.stringify(c.options)} ${String(c.at)}: lacks ${lacks.join(', ')}`);
        }
        dropFormatData(code);
      }
      expect(missing).toEqual([]);
    },
    WALK_TIMEOUT_MS,
  );
});
