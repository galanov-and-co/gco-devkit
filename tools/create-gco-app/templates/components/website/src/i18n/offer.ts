import { leanMatch } from '@galanov-and-co/i18n/picker';
import { acceptLanguageTags, LOCALE_COOKIE_NAME } from '@galanov-and-co/i18n/routing';

/** The cookie the suggestion line's close button writes, `lang-offer=1`, as the package's picker module writes it. */
export const OFFER_DISMISSED_COOKIE_NAME = 'lang-offer';

/** A suggestion line's three strings, in the language it offers: `_i18n/offer/<tag>.json`, which `gco-i18n sync` writes. */
export interface OfferStrings {
  readonly line: string;
  readonly link: string;
  readonly close: string;
}

/** The suggestion line the server renders: the language it offers and its strings. */
export interface OfferLine extends OfferStrings {
  readonly tag: string;
}

/**
 * What the server knows of a page's suggestion line: the line to render; `undefined`, no line; or `'browser'`, which a
 * static build answers, since its pages are built before any request: the page ships the line hidden and empty, and
 * the picker module decides and fills it in the browser.
 */
export type ServerOffer = OfferLine | 'browser' | undefined;

const language = (tag: string): string => (tag.split('-')[0] ?? '').toLowerCase();

/** Whether the `Cookie` header holds a cookie named `name`, whatever its value, as the picker module reads it. */
function hasCookie(header: string | null, name: string): boolean {
  return (header ?? '').split(';').some((part) => part.trim().split('=')[0] === name);
}

/**
 * The language the suggestion line offers on a page in `page`, decided as the picker module decides it in the
 * browser (`@galanov-and-co/i18n`'s README, "The offer"), from the request instead: with neither a `locale` nor a
 * `lang-offer` cookie, the match of `Accept-Language`, by quality, over the match table, where its language is not
 * the page's and the website serves it. `undefined` where no line is offered.
 */
export function offerTag(
  request: Request,
  page: string,
  table: string,
  served: readonly string[],
): string | undefined {
  const cookies = request.headers.get('Cookie');
  if (hasCookie(cookies, LOCALE_COOKIE_NAME) || hasCookie(cookies, OFFER_DISMISSED_COOKIE_NAME))
    return undefined;
  const tag = leanMatch(acceptLanguageTags(request.headers.get('Accept-Language')), table);
  if (tag === undefined || language(tag) === language(page) || !served.includes(tag))
    return undefined;
  return tag;
}

/** An offer file's body as its strings, or `undefined` where it is not three strings. */
export function offerStrings(body: unknown): OfferStrings | undefined {
  if (typeof body !== 'object' || body === null) return undefined;
  const { line, link, close } = body as Record<string, unknown>;
  return typeof line === 'string' && typeof link === 'string' && typeof close === 'string'
    ? { line, link, close }
    : undefined;
}

/**
 * The suggestion line for a request, given how this mode reads an offer file (`read`, through the `ASSETS` binding
 * in workerd). A file that cannot be read gives no line.
 */
export async function lineFor(
  request: Request,
  page: string,
  options: {
    readonly table: string;
    readonly served: readonly string[];
    readonly read: (tag: string) => Promise<OfferStrings | undefined>;
  },
): Promise<OfferLine | undefined> {
  const tag = offerTag(request, page, options.table, options.served);
  if (tag === undefined) return undefined;
  const strings = await options.read(tag);
  return strings === undefined ? undefined : { tag, ...strings };
}

/**
 * `read` cached per isolate: each language's file is read once, and read again after a read that failed or threw.
 */
export function cachedReader(
  read: (tag: string) => Promise<OfferStrings | undefined>,
): (tag: string) => Promise<OfferStrings | undefined> {
  const cache = new Map<string, Promise<OfferStrings | undefined>>();
  return (tag) => {
    let strings = cache.get(tag);
    if (strings === undefined) {
      strings = read(tag)
        .catch(() => undefined)
        .then((found) => {
          if (found === undefined) cache.delete(tag);
          return found;
        });
      cache.set(tag, strings);
    }
    return strings;
  };
}
