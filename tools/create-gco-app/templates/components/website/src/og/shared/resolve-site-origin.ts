export interface ResolveSiteOriginOptions {
  requestUrl?: string;
  siteOrigin?: string;
  fallbackOrigin?: string;
}

/**
 * Resolve absolute origin for SSR image asset URLs.
 * Priority: request URL origin -> Astro `site` origin -> configured fallback.
 */
export function resolveSiteOrigin(options: ResolveSiteOriginOptions): string {
  const { requestUrl, siteOrigin, fallbackOrigin } = options;

  if (requestUrl) {
    try {
      return new URL(requestUrl).origin;
    } catch {
      // Ignore invalid request URL and fall back to other origins.
    }
  }

  return siteOrigin ?? fallbackOrigin ?? '';
}
