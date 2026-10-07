export const prerender = false;

import type { APIRoute } from 'astro';

import pkg from '#pkg';
import { assertEveryAstroPageHasMeta } from '@/og/shared/assert-page-meta.ts';
import { OG_HEIGHT, OG_IMAGE_ROUTE, OG_WIDTH } from '@/og/shared/og-config.ts';
import { buildOGImageHTML } from '@/og/shared/og-template.ts';
import { resolveSiteOrigin } from '@/og/shared/resolve-site-origin.ts';

/** Logo path relative to site root (served from public/) */
const LOGO_PATH = '/logo.png';
type CloudflareCacheStorage = CacheStorage & { default?: Cache };

// Same build-time invariant as the static endpoint (keys only; lazy globs).
assertEveryAstroPageHasMeta(
  Object.keys(import.meta.glob('/src/pages/**/*.{astro,md,mdx}')),
  Object.keys(import.meta.glob('/src/pages/**/*.meta.ts')),
);

export const GET: APIRoute = async ({ params, request, site }) => {
  // `src/pages/og/[...route].ts` has no extension of its own, so the rest parameter carries the `.png` of the URL
  // the pages advertise (`getOGImagePath`); the static endpoint's file, `[...route].png.ts`, takes it off.
  if (params['route'] !== `${OG_IMAGE_ROUTE}.png`) return new Response(null, { status: 404 });

  // Cache the rendered image by request URL: rendering is the expensive part of a long-lived isolate.
  const cache = (globalThis.caches as CloudflareCacheStorage | undefined)?.default;
  const cacheKey = new Request(request.url, { method: 'GET' });
  const cached = await cache?.match(cacheKey);
  if (cached) return cached;

  // workers-og is installed by `pnpm mode:ssr` only; the dynamic import keeps it out of the static build.
  // @ts-expect-error — workers-og is only installed in SSR mode (run `pnpm mode:ssr`)
  const { ImageResponse } = await (import('workers-og') as Promise<{
    ImageResponse: new (
      html: string,
      options: { width: number; height: number; fonts: unknown[] },
    ) => Response;
  }>);

  const siteUrl = resolveSiteOrigin({
    requestUrl: request.url,
    siteOrigin: site?.origin,
    fallbackOrigin: (pkg.config as Record<string, string>)['PROD_SITE_URL'],
  });

  // No fonts: the image carries no text.
  const response = new ImageResponse(buildOGImageHTML(`${siteUrl}${LOGO_PATH}`), {
    width: OG_WIDTH,
    height: OG_HEIGHT,
    fonts: [],
  });

  if (cache) await cache.put(cacheKey, response.clone());
  return response;
};
