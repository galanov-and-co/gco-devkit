import { COMPONENT_ROOT } from './i18n/component-root.ts';
import { createLocaleRouter } from './i18n/locale-router.ts';
import { DEFAULT_LOCALE, USER_FACING_LOCALES } from './i18n/locales.ts';

// THE WORKER ENTRY POINT. Its only export is the default handler, and it must
// stay that way: workerd registers every named export of an entry module as an
// entrypoint and refuses one that is not a function or an `ExportedHandler`, so
// a constant exported here stops the Worker STARTING — a failure no build,
// typecheck or `astro preview` can see. `COMPONENT_ROOT` therefore lives in
// `./i18n/component-root.ts`.
//
// USER-FACING, not `LOCALES`, and for the reason `src/middleware.ts` states at
// its own call: `portfolio/rules/i18n.md` §3 bars a pseudo-locale from
// `Accept-Language` and from a stored preference, and this one argument carries
// both — `negotiateLocale` validates the cookie against the same list it
// matches the header against. This is the STATIC-mode entry point; the SSR
// middleware is the other, and narrowing one without the other leaves the mode
// nobody tested wide open.
export default createLocaleRouter({
  locales: USER_FACING_LOCALES,
  defaultLocale: DEFAULT_LOCALE,
  componentRoot: COMPONENT_ROOT,
});
