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

const cachedNumberFormat = memoizeFormatter((locale, options: Intl.NumberFormatOptions | undefined) => {
  const Class = (formatJsFor('number', locale) as typeof Intl.NumberFormat | undefined) ?? Intl.NumberFormat;
  const format = new Class(locale, options);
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
