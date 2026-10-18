import { toLocaleTag } from '@galanov-and-co/i18n';
import type { LocaleTag } from '@galanov-and-co/i18n';
import { isPseudoRequest, match } from '@galanov-and-co/i18n/registry';
import type { Mode } from '@galanov-and-co/i18n/registry';
import { LOCALE_COOKIE_NAME, acceptLanguageTags, cookieValue } from '@galanov-and-co/i18n/routing';

import { USER_FACING_LOCALES } from './locales.js';

/**
 * The language a request is answered in: the stored choice, then `Accept-Language`, against the user-facing languages
 * this Worker ships, through the registry's matcher; `en` when nothing matches. The stored choice is the `locale`
 * cookie the frontend's language switcher writes (`Path=/`, so it reaches the Worker's routes too), and it outranks
 * the header (portfolio/rules/i18n.md §8), as at the frontend's root (`localeRedirect`); a stored language this Worker
 * does not ship falls through to the header. The header is read as a frontend's root reads it
 * (`acceptLanguageTags`): by RFC 9110 quality, then position, with a range whose weight is malformed dropped. A
 * pseudo-locale is never a candidate, in any environment, and a request for one, stored or in the header
 * (`isPseudoRequest`: the tag as the matcher parses it), is dropped before matching, so `ar-XB` does not reach `ar`
 * however it is spelt: `sync`'s `.assetsignore` keeps the pseudo catalogs out of every upload. Pseudo-locale checks
 * belong to the frontend and mobile.
 */
export function negotiate(header: string | undefined, mode: Mode, cookie?: string): LocaleTag {
  const stored = cookieValue(cookie, LOCALE_COOKIE_NAME);
  const requested = [
    ...(stored === undefined ? [] : [stored]),
    ...acceptLanguageTags(header),
  ].filter((tag) => !isPseudoRequest(tag));
  return toLocaleTag(match(requested, USER_FACING_LOCALES, { mode }));
}
