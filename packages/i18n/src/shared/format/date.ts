/**
 * Date and time formatting.
 *
 * The locale is the second parameter and it is required — a wrapper that could
 * fall back to the runtime's ambient locale would produce different output in a
 * Worker, in a build step and on a phone, and none of those differences show up
 * in a test that runs in only one of them.
 */

import type { LocaleTag } from '../locale.js';
import { memoizeFormatter } from './cache.js';

/** The cached `Intl.DateTimeFormat` for this locale and option set. */
export const getDateTimeFormat: (
  locale: LocaleTag,
  options?: Intl.DateTimeFormatOptions,
) => Intl.DateTimeFormat = memoizeFormatter(
  (locale, options: Intl.DateTimeFormatOptions | undefined) => new Intl.DateTimeFormat(locale, options),
);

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
