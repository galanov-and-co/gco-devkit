import type { APIContext, MiddlewareNext } from 'astro';
import { defineMiddleware } from 'astro:middleware';

import { localeRedirect, normalizeFallbackRewriteResponse } from '@/i18n/locale-router.ts';
import { DEFAULT_LOCALE, USER_FACING_LOCALES } from '@/i18n/locales.ts';
import { paraglideMiddleware } from '@/paraglide/server.js';
import { withStagingNoindex } from '@/utils/staging-noindex.ts';
import pkg from '#pkg';

const componentRoot = import.meta.env.BASE_URL.endsWith('/')
  ? import.meta.env.BASE_URL
  : `${import.meta.env.BASE_URL}/`;

/**
 * Resolve the request's locale for the message runtime.
 *
 * ## Why this file is not optional
 *
 * Astro's `i18n` config routes the REQUEST — it decides that `/de/` exists and
 * sets `Astro.currentLocale`. It tells Paraglide nothing. Without this
 * middleware every message function falls through to `baseLocale`, and the
 * result is a **green build that ships an all-English "German" site**: correct
 * URLs, correct `<html lang="de">`, English copy, no warning anywhere. Nothing
 * in `astro build`, `astro check` or `seo:check` reports it, which is why its
 * presence — and the `strategy` order in `astro.config.ts` that it depends on —
 * is pinned by a scaffolder test rather than left to the build.
 *
 * `paraglideMiddleware` runs the rest of the request inside an async-local
 * store holding the resolved locale, so `getLocale()` is correct for every
 * message call underneath it, including those inside island components rendered
 * on the server. Islands re-resolve the locale independently once hydrated —
 * from the URL, via `urlPatterns` — so both halves have to be right.
 *
 * Runs in both frontend modes. In `static` it executes at build time, once per
 * prerendered page; in `ssr-workers` it executes per request.
 *
 * ## Three shapes that look right and are not
 *
 * All three are silent. None fails a build; two of them fail every page.
 *
 * 1. `next(request)` — the form the inlang docs show. Paraglide hands the
 *    resolver a DELOCALIZED request (`/de/` rewritten to the canonical `/`), for
 *    frameworks whose route tree is not locale-prefixed. Astro's is: feeding
 *    that URL back into `next()` asks Astro for a route that does not exist and
 *    **every page in the build comes out as Astro's 404 page**, exit code 0. Call
 *    `next()` with no argument and let Astro keep the route it already matched.
 *
 * 2. Passing `context.request` unconditionally. Paraglide reads
 *    `Sec-Fetch-Dest` off the headers, and on a prerendered page
 *    `Astro.request.headers` does not exist — so every page logs a warning
 *    advising `export const prerender = false`, which for a static frontend is
 *    advice straight off a cliff. A prerendered route has no real request, and
 *    the `url` strategy needs nothing but the URL, so synthesize one. An
 *    SSR request keeps its real headers, which is what a later cookie or
 *    `Accept-Language` strategy would need.
 *
 * 3. Letting Paraglide read the locale off `context.url`. It cannot: under
 *    `i18n.fallback` with `fallbackType: 'rewrite'`, a locale with no pages of
 *    its own is SERVED FROM the default locale's page, and `Astro.url` is the
 *    rewrite TARGET. On `/de/` it reads `/en/` while `Astro.currentLocale` — the
 *    correct answer — reads `de`. Paraglide then resolves `en` and the German
 *    page ships in English, which is precisely the failure this file exists to
 *    prevent, reintroduced from the other side. `originPathname` is the request
 *    as it arrived, before any rewrite, and is what `effectiveRequestUrl` must
 *    carry.
 */
export const onRequest = defineMiddleware(async (context, next) => {
  const response = await resolve(context, next);
  // SSR only: a prerendered page is an asset, which `public/_headers` covers.
  return context.isPrerendered
    ? response
    : withStagingNoindex(response, context.url, pkg.config.STAGING_SITE_URL);
});

async function resolve(context: APIContext, next: MiddlewareNext): Promise<Response> {
  // Runtime negotiation owns only this component's root. The same response
  // builder and pure negotiator power the static Worker entrypoint, so cookie,
  // Accept-Language, status and cache semantics cannot drift between modes.
  if (!context.isPrerendered) {
    // USER-FACING, not `LOCALES`. `portfolio/rules/i18n.md` §3: a pseudo-locale is
    // never resolved from `Accept-Language` or a stored preference. Both paths
    // run through this one argument — `negotiateLocale` takes a single `locales`
    // list and validates the cookie against it before it looks at any header —
    // so narrowing it here covers the cookie too, and the cookie is the sharper
    // of the two: §8 makes a stored preference permanent, so a pseudo-locale
    // accepted once is accepted forever.
    //
    // This is the SSR entry point. The static Worker has its own, in
    // `src/locale-router.ts`, and it must be narrowed there as well — a
    // deployment runs one of the two, never both.
    const redirect = localeRedirect(context.request, {
      locales: USER_FACING_LOCALES,
      defaultLocale: DEFAULT_LOCALE,
      componentRoot,
    });
    if (redirect) return redirect;
  }

  const request = context.isPrerendered ? new Request(context.url) : context.request;
  const effectiveRequestUrl = new URL(context.originPathname, context.url);

  return paraglideMiddleware(request, async () => normalizeFallbackRewriteResponse(await next()), {
    effectiveRequestUrl,
  });
}
