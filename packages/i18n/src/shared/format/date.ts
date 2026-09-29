/**
 * Date and time formatting.
 *
 * The locale is the second parameter and it is required — a wrapper that could
 * fall back to the runtime's ambient locale would produce different output in a
 * Worker, in a build step and on a phone, and none of those differences show up
 * in a test that runs in only one of them.
 */

import { resolveFormatLocale } from '../../registry/format-locale.js';
import { I18nError } from '../errors.js';
import { formatJsFor } from '../format-data.js';
import type { LocaleTag } from '../locale.js';
import { memoizeFormatter } from './cache.js';

const cachedDateTimeFormat = memoizeFormatter((locale, options: Intl.DateTimeFormatOptions | undefined) => {
  const FormatJs = formatJsFor('date', locale) as typeof Intl.DateTimeFormat | undefined;
  if (FormatJs === undefined) return new Intl.DateTimeFormat(locale, options);
  const format = new FormatJs(locale, options);
  // FormatJS formats a zone it holds no data for in UTC, and reports no zone: refuse it rather than print UTC.
  if (options?.timeZone !== undefined && format.resolvedOptions().timeZone === undefined) {
    throw new I18nError(
      `${locale}: its dates format through FormatJS, which holds no data for the time zone "${options.timeZone}"`,
    );
  }
  return format;
});

/**
 * The cached `Intl.DateTimeFormat` for this locale and option set, built for
 * the locale format resolution gives the `date` set: the language's own, or its
 * registry `format_locale` where CLDR has no dates for it.
 */
export function getDateTimeFormat(locale: LocaleTag, options?: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  return cachedDateTimeFormat(resolveFormatLocale(locale, 'date'), options);
}

/**
 * Format an instant. Accepts a `Date` or an epoch-milliseconds number; both are
 * absolute, which is the only thing that can be formatted into a locale.
 */
export function formatDate(
  value: Date | number,
  locale: LocaleTag,
  options?: Intl.DateTimeFormatOptions,
): string {
  return getDateTimeFormat(locale, options).format(value);
}

/**
 * Format an instant as parts, for a UI that needs to style a component of the
 * output (a large day-of-month, a de-emphasized year) without splitting a
 * formatted string by hand.
 */
export function formatDateToParts(
  value: Date | number,
  locale: LocaleTag,
  options?: Intl.DateTimeFormatOptions,
): Intl.DateTimeFormatPart[] {
  return getDateTimeFormat(locale, options).formatToParts(value);
}
