/**
 * The language sheet's rows and their order, kept apart from the sheet's look
 * so a restyle of `language-sheet.tsx` never touches them.
 *
 * The rows are `pickerRows`'s, the website picker's: one per shipped language,
 * pseudo-locales left out, each named in itself (the registry's `nativeName`)
 * and in the app's language, the second read from the active built catalog's
 * `language.<tag>` names. The device's languages that the app ships come
 * first, as the browser's do on the web.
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
 * languages, then the rows of the first four of the device's languages moved
 * to the top, in the device's order. A device language that matches no shipped
 * one, so that the matcher would answer English for it, moves nothing.
 */
export function sheetRows(
  page: string,
  t: T,
  device: readonly string[],
  mode: Mode = MODE,
): PickerRow[] {
  const rows = pickerRows({ page, shipped: LOCALES, t });
  const leading = device
    .slice(0, SUGGESTED)
    .map((tag) => linkedLanguage(tag, mode))
    .map((tag) => rows.find((row) => row.tag === tag))
    .filter((row) => row !== undefined);
  return [...new Set([...leading, ...rows])];
}
