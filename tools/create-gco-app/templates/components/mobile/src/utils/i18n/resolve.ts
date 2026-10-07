/**
 * Which language to render in: the registry's `match` over the stored choice,
 * then the device's languages, against the languages this app ships.
 *
 * `match` falls back by region and script (`de-CH` reaches `de`, `zh-TW`
 * reaches `zh-Hant`), accepts a pseudo-locale only by its exact tag and only
 * outside production, and answers `en` when nothing matches. A stored choice
 * outranks the device (portfolio/rules/i18n.md §8).
 */
import { getPseudoLocale, match } from '@galanov-and-co/i18n/registry';
import type { Mode } from '@galanov-and-co/i18n/registry';

import { LOCALES } from './locales';
import type { Locale } from './locales';

/** The shipped language for a stored choice and the device's tags, most preferred first. */
export function resolveLanguage(
  stored: string | undefined,
  device: readonly string[],
  mode: Mode,
): Locale {
  const requested = stored === undefined ? device : [stored, ...device];
  return match(requested, LOCALES, { mode }) as Locale;
}

/**
 * The language a `<scheme>://language/<tag>` link asks for, or `undefined` when
 * the link must do nothing: a pseudo-locale in production.
 */
export function linkedLanguage(tag: string, mode: Mode): Locale | undefined {
  if (mode === 'production' && getPseudoLocale(tag) !== undefined) return undefined;
  return match([tag], LOCALES, { mode }) as Locale;
}
