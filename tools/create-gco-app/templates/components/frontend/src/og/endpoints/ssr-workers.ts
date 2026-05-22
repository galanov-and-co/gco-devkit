export const prerender = false;

import type { APIRoute } from 'astro';

import pkg from '#pkg';
import { OG_HEIGHT, OG_WIDTH } from '@/og/shared/og-config.ts';
import { buildOGImageHTML } from '@/og/shared/og-template.ts';
import { resolvePageKey } from '@/og/shared/resolve-page-key.ts';
import { resolveSiteOrigin } from '@/og/shared/resolve-site-origin.ts';
import { type Page, getOGPageMetadata } from '@/utils/og-image-options.ts';

// SPIKE CAVEAT: The ?arraybuffer Vite import suffix for bundling fonts in SSR Workers
// is not verified to work with @astrojs/cloudflare. If it fails at runtime, use
// loadGoogleFont (network-based, with Cache API caching) as the fallback.
// This file is the reference implementation for SSR mode — production validation
// is deferred to when this endpoint is actually activated via `pnpm mode:ssr`.

/** Logo path relative to site root (served from public/) */
const LOGO_PATH = '/logo.png';
type CloudflareCacheStorage = CacheStorage & { default?: Cache };

/**
 * Eagerly load all pages at module level to build a lookup map for OG metadata.
 * Keys are glob paths like "/src/pages/index.astro", "/src/pages/about.astro", etc.
 */
const pages = import.meta.glob<Page>('/src/pages/**/*.{astro,md,mdx}', { eager: true });

export const GET: APIRoute = async ({ params, request, site }) => {
  // Cache rendered OG responses by full request URL to avoid repeated expensive
  // renderer initialization in long-lived worker isolates.
  const cache = (globalThis.caches as CloudflareCacheStorage | undefined)?.default;
  const cacheKey = new Request(request.url, { method: 'GET' });
  if (cache) {
    const cachedResponse = await cache.match(cacheKey);
    if (cachedResponse) {
      return cachedResponse;
    }
  }

  // workers-og is imported dynamically at runtime in SSR mode.
  // Dynamic import ensures it is not bundled in static mode.
  // NOTE: workers-og is not installed by default (static mode). Run `pnpm mode:ssr` to install it.

  // @ts-expect-error — workers-og is only installed in SSR mode (run `pnpm mode:ssr`)
  const { ImageResponse, loadGoogleFont } = await (import('workers-og') as Promise<{
    ImageResponse: new (
      html: string,
      options: { width: number; height: number; fonts: unknown[] },
    ) => Response;
    loadGoogleFont: (options: { family: string; weight: number }) => Promise<ArrayBuffer>;
  }>);

  const route = params['route'] ?? 'index';

  // Resolve glob key to find the page at runtime
  const result = resolvePageKey(route, pages);

  // Strip leading "/" from glob key before getOGPageMetadata
  // (which expects "src/pages/index.astro" without leading slash)
  const cleanGlobKey = result ? result.globKey.replace(/^\//, '') : route;

  const metadata = getOGPageMetadata(cleanGlobKey, result?.page ?? {}, pkg.config);

  // Load Roboto fonts from Google Fonts (cached by workers-og via Cache API)
  const [robotoRegular, robotoBold] = await Promise.all([
    loadGoogleFont({ family: 'Roboto', weight: 400 }),
    loadGoogleFont({ family: 'Roboto', weight: 700 }),
  ]);

  // Build absolute logo URL for Satori image rendering
  const siteUrl = resolveSiteOrigin({
    requestUrl: request.url,
    siteOrigin: site?.origin,
    fallbackOrigin: (pkg.config as Record<string, string>)['PROD_SITE_URL'],
  });
  const logoUrl = `${siteUrl}${LOGO_PATH}`;

  const htmlString = buildOGImageHTML({
    title: metadata.title,
    description: metadata.description,
    logoUrl,
  });

  const response = new ImageResponse(htmlString, {
    width: OG_WIDTH,
    height: OG_HEIGHT,
    fonts: [
      { name: 'Roboto', data: robotoRegular, weight: 400, style: 'normal' as const },
      { name: 'Roboto', data: robotoBold, weight: 700, style: 'normal' as const },
    ],
  });

  if (cache) {
    await cache.put(cacheKey, response.clone());
  }

  return response;
};
