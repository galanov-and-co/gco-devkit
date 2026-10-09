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

/** FormatJS's `DateTimeFormat`: its zone data is a static map, empty until time-zone data is added. */
type FormatJsDateTimeFormat = typeof Intl.DateTimeFormat & { tzData?: Record<string, unknown> };

/** The IANA names of UTC, any case, which FormatJS resolves to no zone or throws on: formatted as `UTC`. */
export const UTC_ALIAS = /^(etc\/)?(utc|gmt|uct|zulu|universal)$/i;

/**
 * On the FormatJS path the zone must be one FormatJS formats: UTC or a name of it, an offset, or a zone its loaded
 * data holds. For any other it formats UTC's wall time, labelled as that zone or not at all, or throws a bare
 * `RangeError` (PD-88).
 */
const cachedDateTimeFormat = memoizeFormatter((tag, options: Intl.DateTimeFormatOptions | undefined) => {
  const locale = resolveFormatLocale(tag as LocaleTag, 'date');
  const FormatJs = formatJsFor('date', locale) as FormatJsDateTimeFormat | undefined;
  if (FormatJs === undefined) return new Intl.DateTimeFormat(locale, options);
  let format: Intl.DateTimeFormat | undefined;
  try {
    format = new FormatJs(locale, UTC_ALIAS.test(options?.timeZone ?? '') ? { ...options, timeZone: 'UTC' } : options);
  } catch (error) {
    if (!String(error).includes('timeZone')) throw error;
  }
  const zone = format?.resolvedOptions().timeZone ?? '';
  if (format === undefined || !(zone === 'UTC' || /^[+-]\d/.test(zone) || Object.hasOwn(FormatJs.tzData ?? {}, zone))) {
    throw new I18nError(`${tag}: its date set formats through FormatJS, which has no data for the time zone "${options?.timeZone}"`);
  }
  return format;
});

/**
 * The engine's own `Intl.DateTimeFormat` for its default zone, keyed by no locale: a full cache clear drops it, and a
 * registration, whose data never reaches it, keeps it.
 */
const cachedEngineDefault = memoizeFormatter(() => new Intl.DateTimeFormat());

/**
 * The cached `Intl.DateTimeFormat` for this locale and option set, built for
 * the locale format resolution gives the `date` set: the language's own, or its
 * registry `format_locale` where CLDR has no dates for it.
 *
 * On the FormatJS path a call without `timeZone` is given the engine's own zone: FormatJS's default is UTC whatever
 * the engine's is. A zone FormatJS cannot format throws `I18nError` naming the language, the set and the zone.
 */
export function getDateTimeFormat(locale: LocaleTag, options?: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const onFormatJs = formatJsFor('date', resolveFormatLocale(locale, 'date')) !== undefined;
  if (onFormatJs && options?.timeZone === undefined) {
    return cachedDateTimeFormat(locale, { ...options, timeZone: cachedEngineDefault('').resolvedOptions().timeZone });
  }
  return cachedDateTimeFormat(locale, options);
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
