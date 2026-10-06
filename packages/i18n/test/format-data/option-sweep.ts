/**
 * The option shapes the package's formatters are called with, and a realm that calls every one for a language and
 * reports the calls that throw. A realm is a React Native app's (the `./react-native` entry and the language's data
 * alone) or a web page's (the engine's own `Intl`, and the sets the language routes through FormatJS registered with
 * `registerFormatData`).
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Script, createContext } from 'node:vm';
import type { Context } from 'node:vm';

import { build } from 'esbuild';

import { readFormatData } from '../../src/build/format-data.js';
import type { FormatDataSet } from '../../src/registry/sets.js';
import { dataFiles } from './react-native-alone.ts';

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

type Options = Record<string, unknown>;

const product = (base: Options, axes: Record<string, readonly unknown[]>): Options[] =>
  Object.entries(axes).reduce<Options[]>((rows, [key, values]) => rows.flatMap((row) => values.map((value) => ({ ...row, [key]: value }))), [base]);

const NOTATIONS: Options[] = [
  { notation: 'standard' },
  { notation: 'scientific' },
  { notation: 'engineering' },
  { notation: 'compact', compactDisplay: 'short' },
  { notation: 'compact', compactDisplay: 'long' },
];
const COMPACT = NOTATIONS.filter((n) => n['notation'] !== 'scientific' && n['notation'] !== 'engineering');
const CURRENCIES = ['USD', 'EUR', 'JPY', 'KWD'];
const CURRENCY_DISPLAYS = ['symbol', 'narrowSymbol', 'code', 'name'];
const UNIT_DISPLAYS = ['short', 'narrow', 'long'];
/** Every unit ECMA-402 sanctions, and a compound of two. */
const UNITS = [...Intl.supportedValuesOf('unit'), 'kilometer-per-hour', 'liter-per-kilometer'];

/** `formatNumber`'s options: each style under each notation, each display of a currency, and the digit, sign and grouping options. */
export const NUMBER_OPTIONS: Options[] = [
  {},
  ...NOTATIONS,
  ...NOTATIONS.map((n) => ({ ...n, style: 'percent' })),
  ...COMPACT.flatMap((n) => product({ ...n, style: 'currency' }, { currency: CURRENCIES, currencyDisplay: CURRENCY_DISPLAYS, currencySign: ['standard', 'accounting'] })),
  ...COMPACT.slice(1).flatMap((n) => product({ ...n, style: 'unit' }, { unit: ['kilometer', 'kilobyte', 'day', 'kilometer-per-hour'], unitDisplay: UNIT_DISPLAYS })),
  ...COMPACT.flatMap((n) => product(n, { signDisplay: ['always', 'exceptZero', 'never', 'negative'] })),
  ...product({}, { useGrouping: [false, true, 'always', 'min2', 'auto'] }),
  { minimumFractionDigits: 2 },
  { maximumFractionDigits: 0 },
  { minimumFractionDigits: 1, maximumFractionDigits: 3 },
  { minimumIntegerDigits: 3 },
  { minimumSignificantDigits: 2, maximumSignificantDigits: 4 },
  { maximumSignificantDigits: 1, notation: 'compact' },
  { minimumFractionDigits: 2, maximumFractionDigits: 2, roundingIncrement: 5 },
  ...product({ maximumFractionDigits: 0 }, { roundingMode: ['ceil', 'floor', 'expand', 'trunc', 'halfEven'] }),
  { roundingPriority: 'morePrecision', maximumSignificantDigits: 3, maximumFractionDigits: 1 },
  { trailingZeroDisplay: 'stripIfInteger', minimumFractionDigits: 2 },
  { numberingSystem: 'latn' },
  { numberingSystem: 'arab' },
];
/** Zero, each side of it, a fraction, counts of several plural categories, and each magnitude a compact pattern is keyed by. */
export const NUMBER_VALUES = [0, 1, -1, 1.5, 2, 21, 999, 1000, 1234567.891, 2e6, 1e9, 3e12, 1e15, 0.001, -0.5];

/** Each unit in each display. A unit's pattern varies with the plural category alone, so three values reach every one a language has for it. */
export const UNIT_OPTIONS: Options[] = product({ style: 'unit' }, { unit: UNITS, unitDisplay: UNIT_DISPLAYS });
export const UNIT_VALUES = [1, 1.5, 1000];

/** `formatCurrency`'s options (it sets the style and the currency) and its money, in minor units. */
export const CURRENCY_OPTIONS: Options[] = [{}, ...COMPACT.flatMap((n) => product(n, { currencyDisplay: CURRENCY_DISPLAYS, currencySign: ['standard', 'accounting'] }))];
export const MONEY = CURRENCIES.flatMap((currency) => [0, 100, 1999, -250000, 1234567891].map((amount) => ({ amount, currency })));

const STYLES = [undefined, 'full', 'long', 'medium', 'short'];
const FIELDS: Record<string, readonly string[]> = {
  weekday: ['long', 'short', 'narrow'],
  era: ['long', 'short', 'narrow'],
  year: ['numeric', '2-digit'],
  month: ['numeric', '2-digit', 'long', 'short', 'narrow'],
  day: ['numeric', '2-digit'],
  hour: ['numeric', '2-digit'],
  minute: ['numeric', '2-digit'],
  second: ['numeric', '2-digit'],
  fractionalSecondDigits: [1, 2, 3] as unknown as string[],
  dayPeriod: ['narrow', 'short', 'long'],
  timeZoneName: ['short', 'long', 'shortOffset', 'longOffset', 'shortGeneric', 'longGeneric'],
};
const CLOCK = { hour: 'numeric', minute: '2-digit' };

/**
 * `formatDate`'s and `formatDateToParts`'s options, each in UTC (a named zone needs FormatJS's time-zone data, which
 * a language's data does not hold): every pair of date and time style, each field alone in each of its widths, the
 * usual groups of fields, each hour cycle, and a zone given as an offset.
 */
export const DATE_OPTIONS: Options[] = [
  {},
  ...STYLES.flatMap((dateStyle) => STYLES.map((timeStyle) => ({ dateStyle, timeStyle }))).filter((o) => o.dateStyle !== undefined || o.timeStyle !== undefined),
  ...Object.entries(FIELDS).flatMap(([field, widths]) => widths.map((width) => ({ [field]: width }))),
  ...FIELDS['month']!.flatMap((month) => [
    { year: 'numeric', month },
    { month, day: 'numeric' },
    { year: 'numeric', month, day: 'numeric' },
    { weekday: 'long', year: 'numeric', month, day: 'numeric' },
    { weekday: 'short', month, day: 'numeric', ...CLOCK },
    { era: 'short', year: 'numeric', month, day: 'numeric' },
  ]),
  CLOCK,
  { ...CLOCK, second: '2-digit' },
  { ...CLOCK, second: '2-digit', fractionalSecondDigits: 3 },
  { ...CLOCK, dayPeriod: 'long' },
  ...FIELDS['timeZoneName']!.map((timeZoneName) => ({ ...CLOCK, timeZoneName })),
  ...product(CLOCK, { hourCycle: ['h11', 'h12', 'h23', 'h24'] }),
  ...product(CLOCK, { hour12: [true, false] }),
  ...product({ timeStyle: 'short' }, { hourCycle: ['h11', 'h12', 'h23', 'h24'] }),
  ...product({ dateStyle: 'medium', timeStyle: 'short' }, { hour12: [true, false] }),
  { dateStyle: 'long', calendar: 'gregory' },
  { dateStyle: 'long', numberingSystem: 'latn' },
  { dateStyle: 'long', timeStyle: 'long', timeZone: '+05:30' },
].map((options) => ({ timeZone: 'UTC', ...options }));
/** Noon in January, a summer midnight with every clock field non-zero, the last second before 1970, and a leap day afternoon. */
export const DATE_VALUES = [Date.UTC(2026, 0, 15, 12), Date.UTC(2026, 6, 4, 0, 5, 9, 123), Date.UTC(1969, 11, 31, 23, 59, 59), Date.UTC(2024, 1, 29, 13, 30)];

const RELATIVE_UNITS = ['second', 'minute', 'hour', 'day', 'week', 'month', 'quarter', 'year'];
/** `formatRelativeTime`'s options, units (each also in its plural spelling) and values, either side of now. */
export const RELATIVE_OPTIONS: Options[] = [{}, ...product({}, { numeric: ['always', 'auto'], style: ['long', 'short', 'narrow'] })];
export const RELATIVE_UNIT_NAMES = [...RELATIVE_UNITS, ...RELATIVE_UNITS.map((unit) => `${unit}s`)];
export const RELATIVE_VALUES = [0, 1, -1, 2, -2, 3, 5, 11, 21, 100, 1.5, -0.5, 1000000];

/** `formatList`'s options and lists, from none to four items. */
export const LIST_OPTIONS: Options[] = [{}, ...product({}, { type: ['conjunction', 'disjunction', 'unit'], style: ['long', 'short', 'narrow'] })];
export const LISTS = [[], ['A'], ['A', 'B'], ['A', 'B', 'C'], ['A', 'B', 'C', 'D']];

/** `selectPlural`'s options and counts. */
export const PLURAL_OPTIONS: Options[] = [{}, { type: 'cardinal' }, { type: 'ordinal' }, { minimumFractionDigits: 2 }, { type: 'ordinal', maximumSignificantDigits: 2 }];
export const PLURAL_VALUES = [0, 1, 2, 3, 5, 11, 21, 100, 1.5, 1000000];

/** A number range, taken from `getNumberFormat`: each notation, over ranges that end on, start on and straddle a magnitude. */
export const RANGE_OPTIONS: Options[] = [{}, ...NOTATIONS];
export const RANGES = [[0, 1], [1, 1000], [1000, 1000], [-1000, 1000], [1000, 2e6], [999, 3e12]];

export const SHAPES = {
  number: { options: NUMBER_OPTIONS, values: NUMBER_VALUES },
  range: { options: RANGE_OPTIONS, values: RANGES },
  unit: { options: UNIT_OPTIONS, values: UNIT_VALUES },
  currency: { options: CURRENCY_OPTIONS, values: MONEY },
  date: { options: DATE_OPTIONS, values: DATE_VALUES },
  relativeTime: { options: RELATIVE_OPTIONS, units: RELATIVE_UNIT_NAMES, values: RELATIVE_VALUES },
  list: { options: LIST_OPTIONS, values: LISTS },
  plural: { options: PLURAL_OPTIONS, values: PLURAL_VALUES },
};

/** How many calls one language's sweep makes. */
export const CALLS =
  NUMBER_OPTIONS.length * NUMBER_VALUES.length +
  RANGE_OPTIONS.length * RANGES.length * 2 +
  UNIT_OPTIONS.length * UNIT_VALUES.length +
  CURRENCY_OPTIONS.length * MONEY.length +
  DATE_OPTIONS.length * (DATE_VALUES.length + 1) +
  RELATIVE_OPTIONS.length * RELATIVE_UNIT_NAMES.length * RELATIVE_VALUES.length +
  LIST_OPTIONS.length * LISTS.length +
  PLURAL_OPTIONS.length * PLURAL_VALUES.length;

/** One call that threw: the formatter, its options and value as JSON, and the error's text. */
export interface Thrown {
  readonly formatter: string;
  readonly options: string;
  readonly value: string;
  readonly error: string;
}

const SWEEP = `(function (tag, shapes) {
  var P = globalThis.i18n;
  var locale = P.toLocaleTag(tag);
  var thrown = [];
  var calls = 0;
  function each(formatter, shape, values, call) {
    shape.options.forEach(function (options) {
      values.forEach(function (value) {
        calls += 1;
        try {
          if (typeof call(value, options) !== 'string') throw new Error('printed no string');
        } catch (e) {
          thrown.push({ formatter: formatter, options: JSON.stringify(options), value: JSON.stringify(value), error: String(e).split('\\n')[0] });
        }
      });
    });
  }
  each('formatNumber', shapes.number, shapes.number.values, function (v, o) { return P.formatNumber(v, locale, o); });
  each('formatRange', shapes.range, shapes.range.values, function (v, o) { return P.getNumberFormat(locale, o).formatRange(v[0], v[1]); });
  each('formatRangeToParts', shapes.range, shapes.range.values, function (v, o) { return P.getNumberFormat(locale, o).formatRangeToParts(v[0], v[1]).map(function (p) { return p.value; }).join(''); });
  each('formatNumber', shapes.unit, shapes.unit.values, function (v, o) { return P.formatNumber(v, locale, o); });
  each('formatCurrency', shapes.currency, shapes.currency.values, function (v, o) { return P.formatCurrency(v, locale, o); });
  each('formatDate', shapes.date, shapes.date.values, function (v, o) { return P.formatDate(v, locale, o); });
  each('formatDateToParts', shapes.date, shapes.date.values.slice(0, 1), function (v, o) { return P.formatDateToParts(v, locale, o).map(function (p) { return p.value; }).join(''); });
  shapes.relativeTime.units.forEach(function (unit) {
    each('formatRelativeTime', shapes.relativeTime, shapes.relativeTime.values, function (v, o) { return P.formatRelativeTime({ value: v, unit: unit }, locale, o); });
    thrown.forEach(function (row) { if (row.formatter === 'formatRelativeTime' && row.unit === undefined) { row.unit = unit; row.value = JSON.stringify({ value: JSON.parse(row.value), unit: unit }); } });
  });
  thrown.forEach(function (row) { delete row.unit; });
  each('formatList', shapes.list, shapes.list.values, function (v, o) { return P.formatList(v, locale, o); });
  each('selectPlural', shapes.plural, shapes.plural.values, function (v, o) { return P.selectPlural(v, locale, o); });
  return JSON.stringify({ calls: calls, thrown: thrown });
})`;

const sweepIn = (context: object, tag: string): Thrown[] => {
  const { calls, thrown } = JSON.parse(new Script(`${SWEEP}(${JSON.stringify(tag)}, ${JSON.stringify(SHAPES)})`).runInContext(context) as string) as {
    calls: number;
    thrown: Thrown[];
  };
  if (calls !== CALLS) throw new Error(`${tag}: the sweep made ${calls} calls of ${CALLS}`);
  return thrown;
};

const scripts = new Map<string, Script>();
function script(file: string): Script {
  let compiled = scripts.get(file);
  if (compiled === undefined) scripts.set(file, (compiled = new Script(readFileSync(file, 'utf8'), { filename: file })));
  return compiled;
}

/** A React Native app's realm: `entries` (`bundleEntries`), then `tag`'s data alone. */
export function reactNativeRealm(entries: Script, tag: string): Context {
  const context = createContext({});
  entries.runInContext(context);
  for (const file of dataFiles(tag)) script(file).runInContext(context);
  return context;
}

/** The calls that throw for `tag` in a React Native app's realm. */
export function sweepReactNative(entries: Script, tag: string): Thrown[] {
  return sweepIn(reactNativeRealm(entries, tag), tag);
}

/** The `.` entry with FormatJS's four formatter classes beside it, unpolyfilled: a web page's or a Worker's bundle. */
export async function bundleWeb(): Promise<Script> {
  const built = await build({
    stdin: {
      contents: [
        "import * as i18n from './src/index.ts';",
        "import { DateTimeFormat } from '@formatjs/intl-datetimeformat';",
        "import ListFormat from '@formatjs/intl-listformat';",
        "import { NumberFormat } from '@formatjs/intl-numberformat';",
        "import RelativeTimeFormat from '@formatjs/intl-relativetimeformat';",
        'globalThis.i18n = i18n;',
        'globalThis.classes = { number: NumberFormat, date: DateTimeFormat, relativeTime: RelativeTimeFormat, list: ListFormat };',
      ].join('\n'),
      resolveDir: packageRoot,
      loader: 'ts',
    },
    bundle: true,
    format: 'iife',
    platform: 'neutral',
    mainFields: ['module', 'main'],
    write: false,
    logLevel: 'silent',
  });
  return new Script(built.outputFiles[0]?.text ?? '');
}

/**
 * A web realm: `web` (`bundleWeb`), then `sets` of `tag` registered through `registerFormatData`; every other set
 * formats with the realm's own `Intl`, which is Node's.
 */
export function webRealm(web: Script, tag: string, sets: readonly FormatDataSet[]): Context {
  const context = createContext({});
  web.runInContext(context);
  new Script(`i18n.registerFormatData(${JSON.stringify(tag)}, ${JSON.stringify(readFormatData(tag, sets))}, classes)`).runInContext(context);
  return context;
}

/** The calls that throw for `tag` in a web realm. */
export function sweepWeb(web: Script, tag: string, sets: readonly FormatDataSet[]): Thrown[] {
  return sweepIn(webRealm(web, tag, sets), tag);
}
