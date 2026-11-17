/**
 * A compact pattern without a digit placeholder prints alone, as ICU prints it: Italian's long thousand is `mille`.
 *
 * FormatJS's `NumberFormat` reads a digit placeholder from every compact pattern and throws for one without. Wrapping
 * the class's static `__addLocaleData` gives each such pattern a placeholder and a mark before its word, for every
 * entry registered after the wrap and every entry already in `localeData`; a compact formatter of the class, passed
 * through `printingWordAlone`, then drops the number FormatJS prints before a marked word, and the mark.
 */
import { NUMBER_FORMAT_TESTED } from './currency-name-fallback.js';
import { I18nError } from './errors.js';

/** U+2060 WORD JOINER: invisible, and in no CLDR compact pattern. */
const MARK = '⁠';
const NUMBER_PARTS = new Set(['integer', 'group', 'decimal', 'fraction']);

type Patterns = Record<string, Record<string, string>> | undefined;
interface NumberData {
  numbers?: Record<'decimal' | 'currency', Record<string, { short?: Patterns; long?: Patterns }> | undefined>;
}
interface Part { type: string; value: string }
/** FormatJS's formatter: the range methods are newer than the `Intl` types this package compiles against. */
type Ranged = Intl.NumberFormat & { formatRange(start: number, end: number): string; formatRangeToParts(start: number, end: number): Part[] };
interface NumberFormatClass {
  __addLocaleData?: unknown;
  localeData?: unknown;
}

const wrapped = new WeakSet<object>();
const mended = new WeakSet<object>();

function mend(Class: object, data: NumberData | undefined): void {
  for (const systems of [data?.numbers?.decimal, data?.numbers?.currency]) {
    for (const { short, long } of Object.values(systems ?? {})) {
      for (const plurals of [...Object.values(short ?? {}), ...Object.values(long ?? {})]) {
        for (const [category, pattern] of Object.entries(plurals)) {
          // Data another copy of the class mended carries the mark already, and prints it from this class too.
          if (!pattern.includes(MARK)) {
            if (/[0#]/.test(pattern)) continue;
            plurals[category] = `0 ${MARK}${pattern}`;
          }
          mended.add(Class);
        }
      }
    }
  }
}

/** Installs the mend on a FormatJS `NumberFormat` class, once; throws when the class's shape changed. */
export function installCompactWord(Class: NumberFormatClass): void {
  if (wrapped.has(Class)) return;
  const add = Class.__addLocaleData;
  const held = Class.localeData;
  if (typeof add !== 'function' || typeof held !== 'object' || held === null) {
    throw new I18nError(
      `@formatjs/intl-numberformat: the class lacks a function __addLocaleData or an object localeData; ` +
        `the compact-word mend was written against ${NUMBER_FORMAT_TESTED}, so check the installed version`,
    );
  }
  for (const data of Object.values(held)) mend(Class, data as NumberData);
  Class.__addLocaleData = (...data: { data: NumberData }[]): unknown => {
    for (const entry of data) mend(Class, entry.data);
    return (add as (...d: unknown[]) => unknown).apply(Class, data);
  };
  wrapped.add(Class);
}

/** Whether `Class` holds a mended pattern: only its compact formatters can print a mark. */
export function holdsCompactWord(Class: object): boolean {
  return mended.has(Class);
}

function alone<T extends Part>(parts: T[]): T[] {
  const out: T[] = [];
  for (const part of parts) {
    if (part.type === 'compact' && part.value.startsWith(MARK)) {
      if (out[out.length - 1]?.type === 'literal') out.pop();
      while (NUMBER_PARTS.has(out[out.length - 1]?.type ?? '')) out.pop();
      out.push({ ...part, value: part.value.slice(MARK.length) });
    } else out.push(part);
  }
  return out;
}

/**
 * `format` itself, its four formatting methods replaced on the instance: each prints what FormatJS prints, less the
 * number before a marked word and the mark. A string without a mark is returned as FormatJS composed it.
 */
export function printingWordAlone(format: Intl.NumberFormat): Intl.NumberFormat {
  // eslint-disable-next-line @typescript-eslint/unbound-method -- an ECMA-402 accessor: the function it returns is bound to its instance
  const one = format.format;
  const oneParts = format.formatToParts.bind(format);
  const range = (format as Ranged).formatRange.bind(format);
  const rangeParts = (format as Ranged).formatRangeToParts.bind(format);
  const text = (printed: string, parts: () => Part[]): string =>
    printed.includes(MARK) ? alone(parts()).map((part) => part.value).join('') : printed;
  const replace = (value: unknown) => ({ value, writable: true, configurable: true });
  return Object.defineProperties(format, {
    format: replace((value: number) => text(one(value), () => oneParts(value))),
    formatToParts: replace((value: number) => alone(oneParts(value))),
    formatRange: replace((start: number, end: number) => text(range(start, end), () => rangeParts(start, end))),
    formatRangeToParts: replace((start: number, end: number) => alone(rangeParts(start, end))),
  });
}
