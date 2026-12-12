import { offerTag, type OfferOptions } from '@galanov-and-co/i18n/routing';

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

/** An offer file's body as its strings, or `undefined` where it is not three strings. */
export function offerStrings(body: unknown): OfferStrings | undefined {
  if (typeof body !== 'object' || body === null) return undefined;
  const { line, link, close } = body as Record<string, unknown>;
  return typeof line === 'string' && typeof link === 'string' && typeof close === 'string'
    ? { line, link, close }
    : undefined;
}

/**
 * The suggestion line for a request on a page in `page`: the language the package's `offerTag` offers, with its
 * strings, given how this mode reads an offer file (`read`, through the `ASSETS` binding in workerd). A file that
 * cannot be read gives no line.
 */
export async function lineFor(
  request: Request,
  options: OfferOptions & {
    readonly read: (tag: string) => Promise<OfferStrings | undefined>;
  },
): Promise<OfferLine | undefined> {
  const tag = offerTag(request, options);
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
