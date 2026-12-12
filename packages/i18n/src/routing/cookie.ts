/**
 * The stored locale preference: the cookie a chosen locale is remembered in.
 *
 * `portfolio/rules/i18n.md` §8 makes a stored preference outrank `Accept-Language`
 * permanently, and negotiates at the site root only. Nothing on the client can
 * do either without a cookie, and nothing writes one but the switcher: this
 * module is the whole of the write side of that contract.
 *
 * The READ side is `localeRedirect`, which answers `/`. Both halves take the
 * name from here, so they cannot drift. A module of its own, so a browser
 * bundle that imports only the writer carries neither the router nor the
 * registry the router matches against.
 */

/** The cookie name. Shared with whatever negotiates the site root. */
export const LOCALE_COOKIE_NAME = 'locale';

/**
 * One year, in seconds.
 *
 * A locale preference is not a session fact — a reader who picks German means
 * it on their next visit, and re-negotiating from `Accept-Language` after a
 * short expiry would silently overrule them. One year is the ceiling most
 * browsers still honour for a `Max-Age` on a first-party cookie.
 */
export const LOCALE_COOKIE_MAX_AGE_SECONDS = 60 * 60 * 24 * 365;

/**
 * The `document.cookie` string that stores `locale` as the reader's preference.
 *
 * `Path=/` is deliberately the domain root and NOT the Astro `base`: the
 * negotiation this cookie exists for happens at `/`, above every frontend's
 * serving prefix, so a cookie scoped to `/main` would be invisible exactly
 * where it is read.
 *
 * `SameSite=Lax` lets the cookie ride a top-level navigation — which is how it
 * arrives at the root the next time the reader types the bare domain — while
 * keeping it off cross-site subrequests. There is no `Secure`: the same
 * scaffold runs on `http://localhost` in development, and a preference that
 * silently stops persisting there is worse than one readable on a network that
 * can already read the page it came from.
 *
 * The value is percent-encoded. A BCP 47 tag never needs it, which is the
 * point: an unexpected value carrying `;` would otherwise append cookie
 * ATTRIBUTES rather than be stored as a value.
 */
export function localeCookie(locale: string): string {
  return [
    `${LOCALE_COOKIE_NAME}=${encodeURIComponent(locale)}`,
    'Path=/',
    `Max-Age=${LOCALE_COOKIE_MAX_AGE_SECONDS}`,
    'SameSite=Lax',
  ].join('; ');
}

/** The cookie that dismisses the suggestion line. Shared with whatever decides the line on the server (`offerTag`). */
export const OFFER_DISMISSED_COOKIE_NAME = 'lang-offer';

/**
 * The `document.cookie` string the suggestion line's close button writes: `lang-offer=1`, stored as `locale` is
 * (`localeCookie`), so closing the line keeps it closed for a year, on every page.
 */
export const OFFER_DISMISSED_COOKIE = localeCookie('').replace(`${LOCALE_COOKIE_NAME}=`, `${OFFER_DISMISSED_COOKIE_NAME}=1`);
