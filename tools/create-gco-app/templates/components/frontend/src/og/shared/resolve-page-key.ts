import type { PageMetaSource } from '@/utils/og-image-options.ts';

export interface PageKeyResult {
  source: PageMetaSource;
  globKey: string;
}

const PAGES_PREFIX = '/src/pages/';

/**
 * Derive a page's route key from an `import.meta.glob` key.
 *
 *   /src/pages/_index.meta.ts      -> index
 *   /src/pages/_about.meta.ts      -> about
 *   /src/pages/blog/_post.meta.ts  -> blog/post
 *   /src/pages/blog/_index.meta.ts -> blog        (directory index)
 *   /src/pages/index.astro         -> index       (used by the build invariant)
 *   /src/pages/guide.md            -> guide       (native frontmatter)
 *
 * `.meta.ts` files are underscore-prefixed so Astro excludes them from routing
 * (docs.astro.build/en/guides/routing/#excluding-pages) while keeping them
 * importable and glob-collectable. The leading `_` on the final path segment is
 * stripped here so a page and its meta module share one route key.
 */
export function routeKeyFromGlobKey(globKey: string): string {
  const relative = globKey.replace(/^\//, '').replace(/^src\/pages\//, '');
  const withoutExt = relative.replace(/\.meta\.ts$/, '').replace(/\.(astro|md|mdx)$/, '');
  // Strip the underscore that prefixes the final segment of a `.meta.ts` key.
  const withoutMetaPrefix = withoutExt.replace(/(^|\/)_/, '$1');
  const route = withoutMetaPrefix.replace(/\/index$/, '');
  return route === '' ? 'index' : route;
}

/**
 * The underscore-prefixed `.meta.ts` sibling glob key for an `.astro` page key.
 *
 *   /src/pages/index.astro     -> /src/pages/_index.meta.ts
 *   /src/pages/blog/post.astro -> /src/pages/blog/_post.meta.ts
 */
export function metaSiblingForAstroKey(astroKey: string): string {
  const slash = astroKey.lastIndexOf('/');
  const dir = astroKey.slice(0, slash + 1);
  const base = astroKey.slice(slash + 1).replace(/\.astro$/, '');
  return `${dir}_${base}.meta.ts`;
}

/**
 * Resolve a URL route param (e.g. "about", "blog/post", "index") to a page
 * metadata source and its glob key, or undefined if not found.
 *
 * The catch-all OG route receives the path segment after /og/ and before .png,
 * e.g. /og/login.png -> route="login" -> "/src/pages/_login.meta.ts". Checks the
 * underscore-prefixed `.meta.ts` sibling (for `.astro` pages), then a
 * directory-index `.meta.ts`, then native `.md`/`.mdx` frontmatter.
 *
 * @returns Both the resolved metadata source and its glob key, or undefined.
 */
export function resolvePageKey(
  route: string,
  sources: Record<string, PageMetaSource>,
): PageKeyResult | undefined {
  // Remove .png suffix if present (Astro strips it via the param, but be safe).
  const cleanRoute = route.replace(/\.png$/, '');

  const slash = cleanRoute.lastIndexOf('/');
  const dir = slash >= 0 ? cleanRoute.slice(0, slash + 1) : '';
  const base = slash >= 0 ? cleanRoute.slice(slash + 1) : cleanRoute;

  // `.meta.ts` sibling of a same-named `.astro` page.
  const metaKey = `${PAGES_PREFIX}${dir}_${base}.meta.ts`;
  if (sources[metaKey]) return { source: sources[metaKey], globKey: metaKey };

  // Directory-index `.meta.ts` (e.g. "blog" -> /src/pages/blog/_index.meta.ts).
  const metaIndexKey = `${PAGES_PREFIX}${cleanRoute}/_index.meta.ts`;
  if (sources[metaIndexKey]) return { source: sources[metaIndexKey], globKey: metaIndexKey };

  // Native `.md` / `.mdx` frontmatter.
  for (const ext of ['.md', '.mdx']) {
    const mdKey = `${PAGES_PREFIX}${cleanRoute}${ext}`;
    if (sources[mdKey]) return { source: sources[mdKey], globKey: mdKey };
  }

  return undefined;
}
