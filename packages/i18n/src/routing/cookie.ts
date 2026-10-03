/**
 * The cookie a reader's chosen language is stored in. `localeRedirect` reads it; a frontend's language switcher
 * writes it, so both import this one name and cannot drift. A module of its own, so a browser bundle that imports
 * only the name carries neither the router nor the registry the router matches against.
 */
export const LOCALE_COOKIE_NAME = 'locale';
