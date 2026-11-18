import { createLocaleRouter } from '@galanov-and-co/i18n/routing';

import { COMPONENT_ROOT } from './i18n/component-root.ts';
import { USER_FACING_LOCALES } from './i18n/locales.ts';

// THE WORKER ENTRY POINT of static mode. Its only export is the default handler: workerd registers every named
// export of an entry module as an entrypoint and refuses a constant, so the Worker would not start.
//
// USER-FACING, not `LOCALES`: `gco-i18n sync`'s `public/.assetsignore` keeps the pseudo-locales' pages out of
// every upload, and `portfolio/rules/i18n.md` §3 never resolves one from `Accept-Language` or a stored choice.
export default createLocaleRouter({
  locales: USER_FACING_LOCALES,
  componentRoot: COMPONENT_ROOT,
});
