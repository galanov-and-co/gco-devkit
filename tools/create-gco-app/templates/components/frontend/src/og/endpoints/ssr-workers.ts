export const prerender = false;

import type { APIRoute } from 'astro';

import pkg from '#pkg';
import { DEFAULT_LOCALE, LOCALES } from '@/i18n/locales.ts';
import { assertEveryAstroPageHasMeta } from '@/og/shared/assert-page-meta.ts';
import { OG_HEIGHT, OG_WIDTH } from '@/og/shared/og-config.ts';
import { buildOGImageHTML } from '@/og/shared/og-template.ts';
import { resolvePageKey } from '@/og/shared/resolve-page-key.ts';
import { resolveSiteOrigin } from '@/og/shared/resolve-site-origin.ts';
import { type PageMetaSource, getOGPageMetadata } from '@/utils/og-image-options.ts';

// SPIKE CAVEAT: The ?arraybuffer Vite import suffix for bundling fonts in SSR Workers
// is not verified to work with @astrojs/cloudflare. If it fails at runtime, use
// loadGoogleFont (network-based, with Cache API caching) as the fallback.
// This file is the reference implementation for SSR mode — production validation
// is deferred to when this endpoint is actually activated via `pnpm mode:ssr`.

/** Logo path relative to site root (served from public/) */
const LOGO_PATH = '/logo.png';
type CloudflareCacheStorage = CacheStorage & { default?: Cache };

/**
 * Eagerly load page metadata sources at module level to build a lookup map for
 * OG metadata: co-located `_<page>.meta.ts` modules (for `.astro` pages) plus
 * native `.md`/`.mdx` frontmatter. Keys look like "/src/pages/_index.meta.ts".
 */
const metaModules = import.meta.glob<PageMetaSource>('/src/pages/**/*.meta.ts', { eager: true });
const mdModules = import.meta.glob<PageMetaSource>('/src/pages/**/*.{md,mdx}', { eager: true });
const sources: Record<string, PageMetaSource> = { ...metaModules, ...mdModules };

// Same build-time invariant as the static endpoint (keys only; lazy glob).
assertEveryAstroPageHasMeta(
  Object.keys(import.meta.glob('/src/pages/**/*.{astro,md,mdx}')),
  Object.keys(metaModules),
);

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

  // Resolve the route to its page metadata source at runtime.
  const result = resolvePageKey(route, sources, {
    defaultLocale: DEFAULT_LOCALE,
    locales: LOCALES,
  });

  const metadata = getOGPageMetadata(route, result?.source ?? {}, pkg.config);

  // Load Roboto fonts from Google Fonts (cached by workers-og via Cache API).
  // CJK cliff: this Latin-only family must stay aligned with i18n/font-coverage.ts.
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
