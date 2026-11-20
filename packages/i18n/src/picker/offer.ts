/**
 * The suggestion line: the page offered in the browser's language, in that language. It shows only to a visitor
 * with no stored choice (`locale`) and no dismissal (`lang-offer`), on a matcher hit whose language differs from the
 * page's and that a row links (`portfolio/rules/i18n.md` §8: a stored choice outranks the browser).
 */
import { localeCookie } from '../routing/cookie.js';
import { leanMatch } from './match.js';

/** The strings `<prefix>/<tag>.json` holds, written by `gco-i18n sync` from the catalog. */
interface OfferStrings {
  readonly line: string;
  readonly link: string;
  readonly close: string;
}

/** The dismissal: closing the line keeps it closed for a year, on every page. */
export const OFFER_DISMISSED_COOKIE = localeCookie('').replace('locale=', 'lang-offer=1');

const language = (tag: string): string => tag.split('-')[0]!.toLowerCase();

/** Decides the offer under `root` and, when one is due, fetches its strings and shows it. A failed fetch shows nothing. */
export async function initOffer(table: string, root: ParentNode): Promise<void> {
  const offer = root.querySelector<HTMLElement>('[data-lang-offer]');
  if (offer === null || /(^|; )(locale|lang-offer)=/.test(document.cookie)) return;
  const tag = leanMatch(navigator.languages, table);
  if (tag === undefined || language(tag) === language(document.documentElement.lang)) return;
  const row = root.querySelector<HTMLAnchorElement>(`[data-lang-list]>* a[hreflang="${tag}"]`);
  if (row === null) return;
  const slot = <E extends HTMLElement>(name: string): E =>
    offer.querySelector<E>(`[data-lang-offer-${name}]`)!;
  try {
    const response = await fetch(`${offer.dataset['langOffer']}/${tag}.json`);
    if (!response.ok) return;
    const { line, link, close } = (await response.json()) as OfferStrings;
    const own = row.querySelector<HTMLElement>('[lang][dir]')!;
    const anchor = slot<HTMLAnchorElement>('link');
    const button = slot('close');
    slot('line').textContent = line;
    anchor.textContent = link;
    anchor.href = row.href;
    anchor.hreflang = tag;
    anchor.onclick = () => (document.cookie = localeCookie(tag));
    offer.lang = own.lang;
    offer.dir = own.dir;
    button.setAttribute('aria-label', close);
    button.onclick = () => {
      document.cookie = OFFER_DISMISSED_COOKIE;
      offer.hidden = true;
    };
    offer.hidden = false;
  } catch {
    // Offline, blocked or not JSON: no offer.
  }
}
