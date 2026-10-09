/**
 * FormatJS data a runtime lacks, registered for a language (D13, option B; phase-7-cldr-data.md "Design").
 *
 * A set registered here formats through the FormatJS class it was registered with, in every engine, for the locale
 * `resolveFormatLocale` gives it; every other set keeps the engine's own `Intl`. Workers (`catalogFor`), Node
 * (`./build`) and a browser page's generated data module register through this one function.
 */
import { resolveFormatLocale } from '../registry/format-locale.js';
import type { FormatDataSet } from '../registry/sets.js';
import { installCompactWord } from './compact-word.js';
import { installCurrencyNameFallback } from './currency-name-fallback.js';
import { I18nError } from './errors.js';
import { clearFormatterCaches } from './format/cache.js';
import { installRelativeTimeFallback } from './relative-time-fallback.js';

/** Per set, the arguments FormatJS's `locale-data/<tag>.js` passes to `__addLocaleData`. */
export type FormatData = Partial<Record<FormatDataSet, readonly unknown[]>>;

/** A FormatJS formatter class: constructed like its `Intl` namesake, with a static `__addLocaleData`. */
export interface FormatJsClass {
  new (locale: string, options?: never): { resolvedOptions(): { locale: string } };
  __addLocaleData(...data: unknown[]): void;
  /** FormatJS's data by locale, which `__addLocaleData` fills; absent on a class FormatJS did not write. */
  readonly localeData?: Readonly<Record<string, unknown>>;
}
export type FormatJsClasses = Partial<Record<FormatDataSet, FormatJsClass>>;

const registered = new Map<string, FormatJsClass>();

/**
 * The file name, without extension, `./build` writes FormatJS's time-zone data under beside the format data
 * (decisions.md PD-88). No language tag starts with `_`.
 */
export const TIME_ZONE_DATA_FILE = '_tz';

/** The FormatJS class registered for `set` at `locale` (a resolved format locale), or `undefined`: the engine's own. */
export function formatJsFor(set: FormatDataSet, locale: string): FormatJsClass | undefined {
  return registered.get(`${set} ${locale}`);
}

/**
 * `locale`, its truncations, then its canonical alias and the alias's (`kmr` → `ku`): what a formatter may resolve
 * to, and the order `./build` and `gco-i18n sync`'s mobile app data look for a FormatJS data file in. Exported from
 * `./build`.
 */
export function localeChain(locale: string): string[] {
  const out: string[] = [];
  for (const tag of new Set([locale, ...Intl.getCanonicalLocales(locale)])) {
    for (let cut = tag; cut !== ''; cut = cut.slice(0, Math.max(cut.lastIndexOf('-'), 0))) out.push(cut);
  }
  return out;
}

/** The part of FormatJS's date data for a locale that `servesWithoutConstructing` reads. */
interface DateData {
  /** The calendars it formats, preferred first: those its `formats` holds, `iso8601` always among them. */
  readonly ca?: readonly string[];
  /** Per calendar, a getter that parses the calendar's whole pattern table when first read: never read here. */
  readonly formats?: object;
}

/**
 * Whether `Class` formats `locale` with data it holds under `locale` itself, read without constructing a formatter.
 * Only the date set is read: a FormatJS `DateTimeFormat` construction parses the locale's whole pattern table (about
 * 12 ms and 4 MiB per language, S6 diagnosis), and the other sets' constructions are cheap. Registration adds every
 * entry under `locale`, so a non-empty payload always leaves data there. FormatJS looks `locale` up by the engine's
 * canonical form (`ku` for `kmr` in V8), so data must be held under that form too; and data without Gregorian patterns
 * (whose `iso8601` the constructor refuses) is left to the constructor. Anything else is constructed, as every set
 * was before.
 */
function servesWithoutConstructing(set: FormatDataSet, Class: FormatJsClass, locale: string): boolean {
  const { localeData } = Class;
  if (set !== 'date' || localeData === undefined) return false;
  return [locale, ...Intl.getCanonicalLocales(locale)].every((form) => {
    const data = Object.hasOwn(localeData, form) ? (localeData[form] as DateData | undefined) : undefined;
    return (data?.ca?.length ?? 0) > 0 && data?.formats !== undefined && Object.hasOwn(data.formats, 'gregory');
  });
}

/** The locale a formatter `Class` constructs for `locale` resolves to, or `no locale` when construction throws. */
function constructedLocale(Class: FormatJsClass, locale: string): string {
  try {
    return new Class(locale).resolvedOptions().locale;
  } catch {
    return 'no locale';
  }
}

/**
 * Registers `data` for `tag` with `classes` and routes each set's formatters for the set's resolved locale through
 * it. Then each set's formatter must resolve on its locale's chain; otherwise FormatJS fell back to another
 * language's data, and this throws naming the language and set.
 *
 * Only the cached formatters this can change are dropped: those keyed by a locale that formats a registered set at
 * the locale it was registered for (the tag, its resolved format locale, and every tag resolving there), whose
 * formatters now route through FormatJS. Every other cached formatter is kept.
 */
export function registerFormatData(tag: string, data: FormatData, classes: FormatJsClasses): void {
  const routed: [FormatDataSet, string][] = [];
  for (const [set, payload] of Object.entries(data) as [FormatDataSet, readonly unknown[]][]) {
    const Class = classes[set];
    if (Class === undefined) throw new I18nError(`${tag}: format data for ${set} came without its FormatJS class`);
    if (set === 'relativeTime') installRelativeTimeFallback(Class);
    // FormatJS's class holds `localeData`; the compiled number formatter holds no currency names and prints none.
    if (set === 'number' && 'localeData' in Class) {
      installCurrencyNameFallback(Class);
      installCompactWord(Class);
    }
    const locale = resolveFormatLocale(tag, set);
    // An alias target's data (`kmr`'s is `ku`'s) is registered under the code too: FormatJS looks a locale up by
    // the engine's `Intl.getCanonicalLocales`, and WebKit keeps `kmr` where V8 and Gecko give `ku`.
    const aliased = (payload as { locale?: string }[]).filter((entry) => entry.locale !== undefined && entry.locale !== locale);
    Class.__addLocaleData(...payload, ...aliased.map((entry) => ({ ...entry, locale })));
    const resolved = servesWithoutConstructing(set, Class, locale) ? locale : constructedLocale(Class, locale);
    if (!localeChain(locale).includes(resolved)) {
      throw new I18nError(
        `${tag}: its ${set} data did not register for "${locale}"; FormatJS resolved "${resolved}" instead`,
      );
    }
    registered.set(`${set} ${locale}`, Class);
    routed.push([set, locale]);
  }
  clearFormatterCaches((cached) =>
    routed.some(([set, locale]) => {
      if (cached === locale) return true;
      try {
        return resolveFormatLocale(cached, set) === locale;
      } catch {
        return true;
      }
    }),
  );
}
