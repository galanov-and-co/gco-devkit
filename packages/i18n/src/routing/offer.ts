/**
 * The suggestion line, decided on the server: the page offered in the browser's language, for a page the server
 * renders per request. It decides as the `./picker` module decides in the browser, over the same match table, from the
 * request instead of `document.cookie` and `navigator.languages`, so a server-rendered line and a browser-filled one
 * never disagree.
 */
import { leanMatch } from '../picker/match.js';
import { LOCALE_COOKIE_NAME, OFFER_DISMISSED_COOKIE_NAME } from './cookie.js';
import { acceptLanguageTags } from './locale-router.js';

export interface OfferOptions {
  /** The language of the page the line would show on. */
  readonly page: string;
  /** The match table `writeMatchTable` wrote for the product's production set (`./build`). */
  readonly table: string;
  /** The languages the website serves: a match outside them is offered nowhere. */
  readonly served: readonly string[];
}

const language = (tag: string): string => (tag.split('-')[0] ?? '').toLowerCase();

/** Whether the `Cookie` header holds a cookie named `name`, whatever its value, as the picker module reads it. */
function hasCookie(header: string | null, name: string): boolean {
  return (header ?? '').split(';').some((part) => part.trim().split('=')[0] === name);
}

/**
 * The language the suggestion line offers for `request` on a page in `page`: with neither a `locale` nor a
 * `lang-offer` cookie, the match of `Accept-Language`, by quality, over the match table, where its language is not
 * the page's and the website serves it. `undefined` where no line is offered.
 */
export function offerTag(request: Request, { page, table, served }: OfferOptions): string | undefined {
  const cookies = request.headers.get('Cookie');
  if (hasCookie(cookies, LOCALE_COOKIE_NAME) || hasCookie(cookies, OFFER_DISMISSED_COOKIE_NAME)) return undefined;
  const tag = leanMatch(acceptLanguageTags(request.headers.get('Accept-Language')), table);
  if (tag === undefined || language(tag) === language(page) || !served.includes(tag)) return undefined;
  return tag;
}
