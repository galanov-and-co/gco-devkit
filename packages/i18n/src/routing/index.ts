/**
 * The `./routing` entry point: a frontend's root negotiation, the redirect from its root to the reader's
 * language, as a Cloudflare Worker fetch handler and as a function an SSR middleware calls. It imports neither
 * Node nor React, and touches no `document` or `window`.
 */
export { LOCALE_COOKIE_NAME } from './cookie.js';
export {
  acceptLanguageTags,
  cookieValue,
  createLocaleRouter,
  isComponentRoot,
  localeRedirect,
} from './locale-router.js';
export type { LocaleRouterOptions, RouterEnv } from './locale-router.js';
