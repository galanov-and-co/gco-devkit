/**
 * SEO utility functions for consistent meta tag management and structured data generation
 */

import { stripLocalePrefix } from '@/i18n/locale-path.ts';
import type { SeoLengthThresholds } from '@/i18n/seo-thresholds.ts';

// Import for OG image path generation
interface AstroURL {
  pathname: string;
}
type AstroSite = URL | undefined;

// Type definitions for structured data
interface WebPageSchema {
  '@context': 'https://schema.org';
  '@type': 'WebPage';
  name: string;
  description: string;
  url: string;
  inLanguage?: string;
  publisher?: OrganizationSchema;
  mainEntity?: Record<string, unknown>;
}

interface OrganizationSchema {
  '@context': 'https://schema.org';
  '@type': 'Organization';
  name: string;
  url: string;
  logo?: string;
  sameAs?: string[];
}

/**
 * Format page title with optional site name
 * @param title - Page title
 * @param siteName - Optional site name to append
 * @returns Formatted title string
 */
export function formatTitle(title: string, siteName?: string): string {
  if (!siteName) return title;

  // Avoid duplication if title already includes site name
  if (title.toLowerCase().includes(siteName.toLowerCase())) {
    return title;
  }

  return `${title} | ${siteName}`;
}

/**
 * Generate canonical URL from pathname and base URL
 * @param pathname - Page pathname (e.g., '/about/')
 * @param baseUrl - Site base URL (e.g., 'https://example.com')
 * @returns Canonical URL string
 */
// noinspection JSUnusedGlobalSymbols
export function generateCanonical(pathname: string, baseUrl: string): string {
  // Ensure baseUrl doesn't end with slash
  const cleanBaseUrl = baseUrl.replace(/\/$/, '');

  // Ensure pathname starts with slash
  const cleanPathname = pathname.startsWith('/') ? pathname : `/${pathname}`;

  return `${cleanBaseUrl}${cleanPathname}`;
}

/**
 * Validate SEO data for common issues
 * @param data - SEO data to validate
 * @returns Validation results with warnings
 */
export function validateSEOData(
  data: { title: string; description: string; canonical?: string },
  thresholds: SeoLengthThresholds,
): {
  valid: boolean;
  warnings: string[];
} {
  const warnings: string[] = [];

  // Title validation
  if (data.title.length < thresholds.title.minLength) {
    warnings.push(
      `Title too short (${data.title.length} chars). Recommended: ${thresholds.title.minLength}-${thresholds.title.maxLength} characters.`,
    );
  }
  if (data.title.length > thresholds.title.maxLength) {
    warnings.push(
      `Title too long (${data.title.length} chars). Recommended: ${thresholds.title.minLength}-${thresholds.title.maxLength} characters.`,
    );
  }

  // Description validation
  if (data.description.length < thresholds.description.minLength) {
    warnings.push(
      `Description too short (${data.description.length} chars). Recommended: ${thresholds.description.minLength}-${thresholds.description.maxLength} characters.`,
    );
  }
  if (data.description.length > thresholds.description.maxLength) {
    warnings.push(
      `Description too long (${data.description.length} chars). Recommended: ${thresholds.description.minLength}-${thresholds.description.maxLength} characters.`,
    );
  }

  // Canonical URL validation
  if (data.canonical && !data.canonical.startsWith('http')) {
    warnings.push('Canonical URL should be absolute (start with http/https).');
  }

  return {
    valid: warnings.length === 0,
    warnings,
  };
}

/**
 * Create WebPage structured data
 * @param data - Page data for schema generation
 * @returns JSON-LD WebPage schema
 */
export function createWebPageSchema(data: {
  name: string;
  description: string;
  url: string;
  inLanguage?: string;
  publisher?: {
    name: string;
    url: string;
    logo?: string;
  };
}): WebPageSchema {
  const schema: WebPageSchema = {
    '@context': 'https://schema.org',
    '@type': 'WebPage',
    name: data.name,
    description: data.description,
    url: data.url,
  };

  if (data.inLanguage) {
    schema.inLanguage = data.inLanguage;
  }

  if (data.publisher) {
    schema.publisher = createOrganizationSchema(data.publisher);
  }

  return schema;
}

/**
 * Create Organization structured data
 * @param data - Organization data for schema generation
 * @returns JSON-LD Organization schema
 */
export function createOrganizationSchema(data: {
  name: string;
  url: string;
  logo?: string;
  sameAs?: string[];
}): OrganizationSchema {
  const schema: OrganizationSchema = {
    '@context': 'https://schema.org',
    '@type': 'Organization',
    name: data.name,
    url: data.url,
  };

  if (data.logo) {
    schema.logo = data.logo;
  }

  if (data.sameAs && data.sameAs.length > 0) {
    schema.sameAs = data.sameAs;
  }

  return schema;
}

/**
 * The Astro `base`, guaranteed to end in a slash.
 *
 * `import.meta.env.BASE_URL` is NOT normalized: `base: '/main'` in
 * `astro.config.ts` reaches the app as `/main`, so every
 * `` `${import.meta.env.BASE_URL}favicon.svg` `` in the codebase emits
 * `/mainfavicon.svg`. That is a 404 on every asset of every frontend that
 * shares a domain — and it is invisible to a project with a single frontend,
 * where the base is `/` and the concatenation happens to be right.
 *
 * Always build base-relative URLs through this. Measured on Astro 7.1.3.
 */
export function basePath(): string {
  const base: string = import.meta.env.BASE_URL;
  return base.endsWith('/') ? base : `${base}/`;
}

/**
 * Generate Open Graph image path for OG image build-time generation
 * @param params - URL and site information from Astro
 * @returns Generated OG image path
 */
export function getOGImagePath({
  url,
  site,
  locales,
  basePrefix,
}: {
  url: AstroURL;
  site: AstroSite;
  /**
   * The project's declared locales. Passed rather than imported: the declaration
   * module is scaffolder-rendered, and importing it would take this file out of
   * devkit's own test run. `BaseLayout.astro` passes `LOCALES`.
   */
  locales: readonly string[];
  /**
   * Serving prefix derived by the layout from the request and origin paths.
   * This is unambiguous even when the component name is itself a locale tag.
   */
  basePrefix?: string;
}): string {
  // Concatenate without a leading slash on the asset so the result has exactly
  // one slash between base and path.
  const base = basePrefix === undefined ? basePath() : basePrefix === '' ? '/' : `/${basePrefix}`;

  if (!site) {
    console.warn('Astro.site is not configured. OG images may not work correctly.');
    return `${base}images/og-default.jpg`;
  }

  // `url.pathname` includes the configured Astro `base` at runtime (e.g.
  // `/main/about/`). OG image route params are the bare source-page route
  // (`index`, `about`, `blog/post`) — never base-prefixed — so strip the base
  // before deriving the route, then re-prefix the final URL with `base`.
  let route = url.pathname;
  if (base !== '/' && route.startsWith(base)) {
    route = route.slice(base.length);
  }

  // …and never locale-prefixed either. Every locale is prefixed in the URL
  // (`portfolio/rules/i18n.md` §8), so `/de/about/` must resolve to the SAME image as
  // `/en/about/` — `ogRouteKeyFromGlobKey` strips the locale on the emitting
  // side, and the two derivations only agree if both do. Leaving the locale on
  // here asks for `/og/de.png`, which is never built: a 404 `og:image` on every
  // non-default locale that `seo:check` reports as green, because it asserts the
  // tag exists rather than that it resolves.
  route = stripLocalePrefix(route, locales);

  // Remove leading slash
  if (route.startsWith('/')) {
    route = route.slice(1);
  }

  // Remove trailing slash if present
  if (route.endsWith('/')) {
    route = route.slice(0, -1);
  }

  // Empty route means the home page
  if (route === '') {
    return `${base}og/index.png`;
  }

  return `${base}og/${route}.png`;
}

/**
 * Validate Open Graph image configuration
 * @param ogImagePath - Path to the OG image
 * @returns Validation results
 */
export function validateOGImage(ogImagePath: string | null | undefined): {
  valid: boolean;
  warnings: string[];
} {
  const warnings: string[] = [];

  if (!ogImagePath) {
    warnings.push('OG image path is required for social media sharing.');
  }

  if (ogImagePath && !ogImagePath.startsWith('/')) {
    warnings.push('OG image path should be absolute (start with /).');
  }

  if (ogImagePath && ogImagePath.includes('/og/') && !ogImagePath.endsWith('.png')) {
    warnings.push('Generated OG images should have .png extension.');
  }

  return {
    valid: warnings.length === 0,
    warnings,
  };
}

/**
 * Generate breadcrumb structured data
 * @param items - Breadcrumb items with name and url
 * @returns JSON-LD BreadcrumbList schema
 */
// noinspection JSUnusedGlobalSymbols
export function createBreadcrumbSchema(
  items: {
    name: string;
    url: string;
  }[],
): {
  '@context': 'https://schema.org';
  '@type': 'BreadcrumbList';
  itemListElement: {
    '@type': 'ListItem';
    position: number;
    name: string;
    item: string;
  }[];
} {
  return {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: items.map((item, index) => ({
      '@type': 'ListItem',
      position: index + 1,
      name: item.name,
      item: item.url,
    })),
  };
}
