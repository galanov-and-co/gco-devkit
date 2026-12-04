/**
 * Number and currency formatting.
 *
 * Money crosses the wire as an integer count of minor units plus an ISO 4217
 * code, never as a pre-formatted string — a formatted string carries a locale
 * decision that the sender had no business making. Converting minor units to
 * the major unit the formatter wants is the one place that arithmetic belongs.
 */

import { resolveFormatLocale } from '../../registry/format-locale.js';
import { holdsCompactWord, printingWordAlone } from '../compact-word.js';
import { IntlCapabilityError, InvalidMoneyAmountError } from '../errors.js';
import { formatJsFor } from '../format-data.js';
import type { LocaleTag } from '../locale.js';
import { memoizeFormatter } from './cache.js';

/** A money value as it is stored and transported. */
export interface MinorUnitMoney {
  /** Integer count of minor units: 1999 for USD 19.99, 1999 for JPY 1999. */
  readonly amount: number;
  /** ISO 4217 alphabetic code, e.g. `USD`, `JPY`, `KWD`. */
  readonly currency: string;
}

/** Currency formatting options, minus the two this wrapper owns. */
export type CurrencyFormatOptions = Omit<Intl.NumberFormatOptions, 'style' | 'currency'>;

/**
 * Whether `Class` is FormatJS's (its static `localeData`) and `options` ask for long compact currency with a symbol or
 * code. FormatJS 10.1 prints the long decimal word there (`mille USD`); ICU prints the short pattern (`1K USD`).
 */
function printsLongCurrencyAsShort(Class: object, options: Intl.NumberFormatOptions | undefined): boolean {
  const { localeData } = Class as { localeData?: unknown };
  return (
    typeof localeData === 'object' &&
    localeData !== null &&
    options?.notation === 'compact' &&
    options.style === 'currency' &&
    options.compactDisplay === 'long' &&
    options.currencyDisplay !== 'name'
  );
}

/** `format`, its `resolvedOptions` reporting the caller's `compactDisplay: 'long'` it was built in place of. */
function reportingLong(format: Intl.NumberFormat): Intl.NumberFormat {
  const resolved = format.resolvedOptions.bind(format);
  return Object.defineProperty(format, 'resolvedOptions', {
    value: () => ({ ...resolved(), compactDisplay: 'long' }),
    writable: true,
    configurable: true,
  });
}

const cachedNumberFormat = memoizeFormatter((locale, options: Intl.NumberFormatOptions | undefined) => {
  const Class = (formatJsFor('number', locale) as typeof Intl.NumberFormat | undefined) ?? Intl.NumberFormat;
  // The cache keys this instance by the caller's options, so the override reaches only formatters asked for long.
  const asShort = printsLongCurrencyAsShort(Class, options);
  const built = new Class(locale, asShort ? { ...options, compactDisplay: 'short' } : options);
  const format = asShort ? reportingLong(built) : built;
  // A compact pattern without a digit placeholder prints alone (`mille`), as ICU prints it. Both conditions only save
  // work: the replaced methods return what FormatJS prints wherever it prints no mark.
  return options?.notation === 'compact' && holdsCompactWord(Class) ? printingWordAlone(format) : format;
});

/**
 * The cached `Intl.NumberFormat` for this locale and option set, built for the
 * locale format resolution gives the `number` set.
 */
export function getNumberFormat(locale: LocaleTag, options?: Intl.NumberFormatOptions): Intl.NumberFormat {
  return cachedNumberFormat(resolveFormatLocale(locale, 'number'), options);
}

/** Format a plain number — counts, percentages, measurements. */
export function formatNumber(value: number, locale: LocaleTag, options?: Intl.NumberFormatOptions): string {
  return getNumberFormat(locale, options).format(value);
}

/**
 * How many minor units make one major unit of `currency`, as an exponent: 2 for
 * USD, 0 for JPY, 3 for KWD.
 *
 * Read from a formatter built with no caller options, so a caller's
 * `maximumFractionDigits` cannot corrupt the conversion factor.
 */
function minorUnitExponent(locale: LocaleTag, currency: string): number {
  const { maximumFractionDigits } = getNumberFormat(locale, {
    style: 'currency',
    currency,
  }).resolvedOptions();
  if (maximumFractionDigits === undefined) {
    // ECMA-402 always resolves this field for `style: 'currency'`. A runtime
    // that omits it does not know the currency's minor-unit exponent, and a
    // guessed 2 renders JPY 1999 as "¥19.99" — report the gap instead.
    throw new IntlCapabilityError(['Intl.NumberFormat'], [`NumberFormat:${locale}`]);
  }
  return maximumFractionDigits;
}

/**
 * Format money. `money.amount` is a count of minor units and must be an
 * integer — a fractional amount is a caller that already divided, and silently
 * dividing it again renders 19.99 as $0.20.
 */
export function formatCurrency(
  money: MinorUnitMoney,
  locale: LocaleTag,
  options?: CurrencyFormatOptions,
): string {
  if (!Number.isInteger(money.amount)) {
    throw new InvalidMoneyAmountError(money.amount);
  }
  const exponent = minorUnitExponent(locale, money.currency);
  const majorUnits = money.amount / 10 ** exponent;
  return getNumberFormat(locale, { ...options, style: 'currency', currency: money.currency }).format(
    majorUnits,
  );
}
