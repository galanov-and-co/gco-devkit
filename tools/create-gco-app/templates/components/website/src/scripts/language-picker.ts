/**
 * The site's only client script: binds the header's language picker and the suggestion line, through the markup
 * `LanguagePicker.astro` and `LanguageOffer.astro` render. `picker-table.ts` is the match table `gco-i18n sync`
 * writes for the production set. In static mode the module decides and fills the line; in SSR mode the server
 * renders it, and this script stores its close or its choice in the module's cookies.
 */
import { initLanguagePicker } from '@galanov-and-co/i18n/picker';
import { localeCookie } from '@galanov-and-co/i18n/routing';

import { MATCH_TABLE } from '../i18n/picker-table';

/** The dismissal the picker module writes for a line it fills: `lang-offer=1` for a year, as `locale` is stored. */
const OFFER_DISMISSED_COOKIE = localeCookie('').replace('locale=', 'lang-offer=1');

initLanguagePicker({ table: MATCH_TABLE });

// The suggestion line the server rendered: closing it stores the dismissal, following it the choice, as the module
// does for a line it fills itself.
const suggestion = document.querySelector<HTMLElement>('[data-lang-suggestion]');
if (suggestion !== null) {
  suggestion.querySelector('[data-lang-offer-close]')?.addEventListener('click', () => {
    document.cookie = OFFER_DISMISSED_COOKIE;
    suggestion.hidden = true;
  });
  const link = suggestion.querySelector<HTMLAnchorElement>('a[data-lang-offer-link]');
  link?.addEventListener('click', () => {
    document.cookie = localeCookie(link.hreflang);
  });
}
