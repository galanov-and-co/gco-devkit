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

/**
 * Registers `data` for `tag` with `classes` and routes each set's formatters for the set's resolved locale through
 * it. Then each set's formatter must resolve on its locale's chain; otherwise FormatJS fell back to another
 * language's data, and this throws naming the language and set.
 */
export function registerFormatData(tag: string, data: FormatData, classes: FormatJsClasses): void {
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
    let resolved: string;
    try {
      resolved = new Class(locale).resolvedOptions().locale;
    } catch {
      resolved = 'no locale';
    }
    if (!localeChain(locale).includes(resolved)) {
      throw new I18nError(
        `${tag}: its ${set} data did not register for "${locale}"; FormatJS resolved "${resolved}" instead`,
      );
    }
    registered.set(`${set} ${locale}`, Class);
  }
  clearFormatterCaches();
}
