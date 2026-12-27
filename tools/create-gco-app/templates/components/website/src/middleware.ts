import { localeRedirect } from '@galanov-and-co/i18n/routing';
import type { APIContext, MiddlewareNext } from 'astro';
import { defineMiddleware } from 'astro:middleware';

import pkg from '#pkg';
import { USER_FACING_LOCALES } from '@/i18n/locales.ts';
import { logDeployCheck } from '@/utils/deploy-check.ts';
import { withStagingNoindex } from '@/utils/staging-noindex.ts';

const componentRoot = import.meta.env.BASE_URL.endsWith('/')
  ? import.meta.env.BASE_URL
  : `${import.meta.env.BASE_URL}/`;

/**
 * Root negotiation in SSR mode, the same function the static Worker entry (`src/locale-router.ts`) runs. A
 * prerendered page has no request to negotiate, so a static build passes through. `astro dev` runs no Worker: there
 * the root of a static website redirects too, always to the default language, for Astro withholds the headers.
 */
export const onRequest = defineMiddleware(async (context, next) => {
  const response = await resolve(context, next);
  // SSR only: a prerendered page is an asset, which `public/_headers` covers.
  return context.isPrerendered
    ? response
    : withStagingNoindex(response, context.url, pkg.config.STAGING_SITE_URL);
});

async function resolve(context: APIContext, next: MiddlewareNext): Promise<Response> {
  if (!context.isPrerendered) logDeployCheck(context.request);
  if (!context.isPrerendered || import.meta.env.DEV) {
    const redirect = localeRedirect(context.request, {
      locales: USER_FACING_LOCALES,
      componentRoot,
    });
    if (redirect) return redirect;
  }
  return next();
}
