/**
 * Relative time formatting ("3 days ago", "in 2 hours").
 *
 * `Intl.RelativeTimeFormat` is absent on Hermes, so this is one of the wrappers
 * the capability probe exists to protect.
 */

import { resolveFormatLocale } from '../../registry/format-locale.js';
import type { LocaleTag } from '../locale.js';
import { formatJsFor } from '../format-data.js';
import { memoizeFormatter } from './cache.js';

/** A signed magnitude and the unit it counts. Negative is past, positive future. */
export interface RelativeTime {
  readonly value: number;
  readonly unit: Intl.RelativeTimeFormatUnit;
}

const cachedRelativeTimeFormat = memoizeFormatter(
  (locale, options: Intl.RelativeTimeFormatOptions | undefined) =>
    new ((formatJsFor('relativeTime', locale) as typeof Intl.RelativeTimeFormat | undefined) ?? Intl.RelativeTimeFormat)(
      locale,
      options,
    ),
);

/**
 * The cached `Intl.RelativeTimeFormat` for this locale and option set, built
 * for the locale format resolution gives the `relativeTime` set.
 */
export function getRelativeTimeFormat(
  locale: LocaleTag,
  options?: Intl.RelativeTimeFormatOptions,
): Intl.RelativeTimeFormat {
  return cachedRelativeTimeFormat(resolveFormatLocale(locale, 'relativeTime'), options);
}

/** Format a signed offset from now. */
export function formatRelativeTime(
  relative: RelativeTime,
  locale: LocaleTag,
  options?: Intl.RelativeTimeFormatOptions,
): string {
  return getRelativeTimeFormat(locale, options).format(relative.value, relative.unit);
}
