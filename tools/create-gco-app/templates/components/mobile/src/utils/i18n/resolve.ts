/**
 * Which language to render in: the registry's `match` over the stored choice,
 * then the device's languages, against the languages this app ships.
 *
 * `match` falls back by region and script (`de-CH` reaches `de`, `zh-TW`
 * reaches `zh-Hant`), accepts a pseudo-locale only by its exact tag and only
 * outside production, and answers `en` when nothing matches. A stored choice
 * outranks the device (portfolio/rules/i18n.md §8).
 *
 * In production a request for a pseudo-locale is passed over, however it is
 * spelt (`isPseudoRequest`: the tag as the matcher parses it): the matcher
 * alone would take `ar-XB` to `ar`.
 */
import { isPseudoRequest, match } from '@galanov-and-co/i18n/registry';
import type { Mode } from '@galanov-and-co/i18n/registry';

import { DEFAULT_LOCALE, LOCALES } from './locales';
import type { Locale } from './locales';

/** The shipped language for a stored choice and the device's tags, most preferred first. */
export function resolveLanguage(
  stored: string | undefined,
  device: readonly string[],
  mode: Mode,
): Locale {
  const requested = stored === undefined ? device : [stored, ...device];
  const asked =
    mode === 'production' ? requested.filter((tag) => !isPseudoRequest(tag)) : requested;
  return match(asked, LOCALES, { mode }) as Locale;
}

/**
 * The language a `<scheme>://language/<tag>` link asks for, or `undefined` when
 * the link must do nothing: a pseudo-locale in production, or a language the
 * app does not ship. `match` answers `en` for the latter, and a link to it is
 * not a choice of English: kept, it would stop the app following the device.
 */
export function linkedLanguage(tag: string, mode: Mode): Locale | undefined {
  if (mode === 'production' && isPseudoRequest(tag)) return undefined;
  const locale = match([tag], LOCALES, { mode }) as Locale;
  return locale === DEFAULT_LOCALE && !asksForEnglish(tag) ? undefined : locale;
}

/**
 * Whether the matcher reads `tag` as English, by its own parsing (case,
 * aliases, extensions): with `fr` asked after it, `en` wins only when `tag`
 * is English, and `fr` answers every other tag, a malformed one included.
 */
function asksForEnglish(tag: string): boolean {
  return match([tag, 'fr'], [DEFAULT_LOCALE, 'fr'], { mode: 'production' }) === DEFAULT_LOCALE;
}
