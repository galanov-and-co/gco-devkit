/**
 * Relative time formatting ("3 days ago", "in 2 hours").
 *
 * `Intl.RelativeTimeFormat` is absent on Hermes, so this is one of the wrappers
 * the capability probe exists to protect.
 */

import type { LocaleTag } from '../locale.js';
import { memoizeFormatter } from './cache.js';

/** A signed magnitude and the unit it counts. Negative is past, positive future. */
export interface RelativeTime {
  readonly value: number;
  readonly unit: Intl.RelativeTimeFormatUnit;
}

/** The cached `Intl.RelativeTimeFormat` for this locale and option set. */
export const getRelativeTimeFormat: (
  locale: LocaleTag,
  options?: Intl.RelativeTimeFormatOptions,
) => Intl.RelativeTimeFormat = memoizeFormatter(
  (locale, options: Intl.RelativeTimeFormatOptions | undefined) =>
    new Intl.RelativeTimeFormat(locale, options),
);

/** Format a signed offset from now. */
export function formatRelativeTime(
  relative: RelativeTime,
  locale: LocaleTag,
  options?: Intl.RelativeTimeFormatOptions,
): string {
  return getRelativeTimeFormat(locale, options).format(relative.value, relative.unit);
}
