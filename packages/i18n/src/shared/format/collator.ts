/**
 * Locale-aware string comparison.
 *
 * `String.prototype.localeCompare()` with no locale resolves against whatever
 * locale the runtime happens to have, so the same list sorts one way in a
 * Worker and another way on a developer's machine — a difference that survives
 * every test run in a single environment. Every comparison goes through an
 * explicitly-localed collator instead.
 *
 * An explicit locale is not enough for a language the engine has no collation
 * for: `new Intl.Collator('ny')` resolves to the engine's default locale, whose
 * tailoring follows the host (Czech sorts "ch" after "h"). Such a language is
 * sorted with `en`, which has no tailoring, so its order is CLDR root's.
 */

import type { LocaleTag } from '../locale.js';
import { memoizeFormatter } from './cache.js';

/** The locale the collator is constructed with: `locale` where the engine claims it, otherwise `en`. */
function collationLocale(locale: string): string {
  return Intl.Collator.supportedLocalesOf([locale], { localeMatcher: 'lookup' }).length > 0 ? locale : 'en';
}

/**
 * The cached `Intl.Collator` for this locale and option set: the locale's own collation where the engine has it,
 * root order where it does not.
 */
export const getCollator: (locale: LocaleTag, options?: Intl.CollatorOptions) => Intl.Collator =
  memoizeFormatter((locale, options: Intl.CollatorOptions | undefined) => new Intl.Collator(collationLocale(locale), options));

/** A comparator for `Array.prototype.sort`, bound to one locale. */
export function createComparator(
  locale: LocaleTag,
  options?: Intl.CollatorOptions,
): (a: string, b: string) => number {
  // eslint-disable-next-line @typescript-eslint/unbound-method -- an ECMA-402 accessor: the function it returns is bound to its instance
  return getCollator(locale, options).compare;
}
