/**
 * List formatting ("a, b and c").
 *
 * This is the sanctioned alternative to joining translated fragments. A list
 * assembled with `items.join(', ')` plus a hardcoded final conjunction is a
 * sentence built from parts, and a sentence built from parts is not
 * translatable — the separator, the conjunction and the position of both differ
 * by language.
 */

import type { LocaleTag } from '../locale.js';
import { memoizeFormatter } from './cache.js';

/** The cached `Intl.ListFormat` for this locale and option set. */
export const getListFormat: (locale: LocaleTag, options?: Intl.ListFormatOptions) => Intl.ListFormat =
  memoizeFormatter(
    (locale, options: Intl.ListFormatOptions | undefined) => new Intl.ListFormat(locale, options),
  );

/** Join already-localized items into one localized list. */
export function formatList(
  items: readonly string[],
  locale: LocaleTag,
  options?: Intl.ListFormatOptions,
): string {
  return getListFormat(locale, options).format(items);
}
