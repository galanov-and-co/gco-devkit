/**
 * Locale-aware string comparison.
 *
 * `String.prototype.localeCompare()` with no locale resolves against whatever
 * locale the runtime happens to have, so the same list sorts one way in a
 * Worker and another way on a developer's machine — a difference that survives
 * every test run in a single environment. Every comparison goes through an
 * explicitly-localed collator instead.
 */

import type { LocaleTag } from '../locale.js';
import { memoizeFormatter } from './cache.js';

/** The cached `Intl.Collator` for this locale and option set. */
export const getCollator: (locale: LocaleTag, options?: Intl.CollatorOptions) => Intl.Collator =
  memoizeFormatter((locale, options: Intl.CollatorOptions | undefined) => new Intl.Collator(locale, options));

/** A comparator for `Array.prototype.sort`, bound to one locale. */
export function createComparator(
  locale: LocaleTag,
  options?: Intl.CollatorOptions,
): (a: string, b: string) => number {
  return getCollator(locale, options).compare;
}
