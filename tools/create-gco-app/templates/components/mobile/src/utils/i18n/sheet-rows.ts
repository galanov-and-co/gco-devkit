/**
 * The language sheet's rows and their order, kept apart from the sheet's look
 * so a restyle of `language-sheet.tsx` never touches them.
 *
 * The rows are `pickerRows`'s, the website picker's: one per shipped language,
 * pseudo-locales left out, each named in itself (the registry's `nativeName`)
 * and in the app's language, the second read from the active built catalog's
 * `language.<tag>` names. The language the person chose comes first; then
 * the app's rows for the device's first four languages, as the browser's do
 * on the web; then the rest. A person who never chose sees the device's
 * languages first: a language resolved from the device does not move up on
 * its own.
 */
import type { T } from '@galanov-and-co/i18n';
import { pickerRows } from '@galanov-and-co/i18n/registry';
import type { Mode, PickerRow } from '@galanov-and-co/i18n/registry';

import { LOCALES } from './locales';
import { MODE } from './mode';
import { linkedLanguage } from './resolve';

/** How many of the device's languages may move to the top, as on the web. */
const SUGGESTED = 4;

/**
 * The sheet's rows for the app in `page`: `pickerRows` over the shipped
 * languages, with the rows of the first four of the device's languages moved
 * to the top, in the device's order, and the row of `chosen`, the stored
 * choice, above them. The four are the device's first four tags, matched or
 * not, taken before the chosen row is left out of them: a device language
 * that matches no shipped one, so that the matcher would answer English for
 * it, uses a place and moves nothing, and when the chosen row is one of the
 * four, three or fewer follow it. A `chosen` tag with no row moves nothing.
 * No row is listed twice.
 */
export function sheetRows(
  page: string,
  t: T,
  device: readonly string[],
  chosen?: string,
  mode: Mode = MODE,
): PickerRow[] {
  const rows = pickerRows({ page, shipped: LOCALES, t });
  const rowOf = (tag: string | undefined) => rows.find((row) => row.tag === tag);
  const suggested = device.slice(0, SUGGESTED).map((tag) => rowOf(linkedLanguage(tag, mode)));
  const leading = [rowOf(chosen), ...suggested].filter((row) => row !== undefined);
  return [...new Set([...leading, ...rows])];
}
