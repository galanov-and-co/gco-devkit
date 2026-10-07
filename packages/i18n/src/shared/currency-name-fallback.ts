/**
 * The currency-name fallback: a currency CLDR gives a language no name for prints as its ISO code.
 *
 * FormatJS's `NumberFormat` prints an empty name for such a currency under `currencyDisplay: 'name'` (`haw` has a
 * symbol for USD and no name: `3.00 `); ICU prints the code (`3.00 USD`), as FormatJS does for a currency the
 * language's data does not list at all. Wrapping the class's static `__addLocaleData` gives each listed currency
 * without a name its code as the `other` name, for every entry registered after the wrap and every entry already in
 * `localeData`.
 */
import { I18nError } from './errors.js';

/** The `@formatjs/intl-numberformat` version this wrapper was read against. */
export const NUMBER_FORMAT_TESTED = '9.4.3';

interface NumberData {
  currencies?: Record<string, { displayName?: Record<string, string> }>;
}
interface NumberFormatClass {
  __addLocaleData?: unknown;
  localeData?: unknown;
}

const wrapped = new WeakSet<object>();

function fill(data: NumberData | undefined): void {
  for (const [code, currency] of Object.entries(data?.currencies ?? {})) {
    if (currency.displayName !== undefined && Object.keys(currency.displayName).length === 0) currency.displayName['other'] = code;
  }
}

/** Installs the fallback on a FormatJS `NumberFormat` class, once; throws when the class's shape changed. */
export function installCurrencyNameFallback(Class: NumberFormatClass): void {
  if (wrapped.has(Class)) return;
  const add = Class.__addLocaleData;
  const held = Class.localeData;
  if (typeof add !== 'function' || typeof held !== 'object' || held === null) {
    throw new I18nError(
      `@formatjs/intl-numberformat: the class lacks ${typeof add === 'function' ? 'an object localeData' : 'a function __addLocaleData'}; ` +
        `the currency-name fallback was written against ${NUMBER_FORMAT_TESTED}, so check the installed version`,
    );
  }
  for (const data of Object.values(held)) fill(data as NumberData);
  Class.__addLocaleData = (...data: { data: NumberData }[]): unknown => {
    for (const entry of data) fill(entry.data);
    return (add as (...d: unknown[]) => unknown).apply(Class, data);
  };
  wrapped.add(Class);
}
