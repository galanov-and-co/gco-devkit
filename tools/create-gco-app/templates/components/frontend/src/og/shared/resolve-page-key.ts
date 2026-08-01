import { pagePrefixes, stripLocalePrefix } from '@/i18n/locale-path.ts';
import type { PageMetaSource } from '@/utils/og-image-options.ts';

export interface PageKeyResult {
  source: PageMetaSource;
  globKey: string;
}

/**
 * The project's locale declaration, passed in rather than imported.
 *
 * `src/i18n/locales.ts` is rendered by the scaffolder, so importing it here
 * would take this module — and everything that imports it — out of devkit's own
 * test run and leave it provable only inside a generated project. The two OG
 * endpoints pass `{ defaultLocale: DEFAULT_LOCALE, locales: LOCALES }`.
 */
export interface LocaleDeclaration {
  defaultLocale: string;
  locales: readonly string[];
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
 * The route key of the OG IMAGE a page uses — the page's route key with its
 * locale prefix removed.
 *
 *   /src/pages/en/_index.meta.ts     -> index   (not "en")
 *   /src/pages/de/blog/_post.meta.ts -> blog/post
 *   /src/pages/guide.md              -> guide   (an unlocalized native page)
 *
 * ## Why this is not just `routeKeyFromGlobKey`
 *
 * Once `prefixDefaultLocale: true` moves the authored pages under
 * `src/pages/<defaultLocale>/`, `routeKeyFromGlobKey` yields `en` for the home
 * page, so the static OG endpoint emits `/og/en.png` and nothing else. The
 * `og:image` URL, meanwhile, is derived from `Astro.url.pathname` — which is
 * `/de/` on the German page — and asks for `/og/de.png`. The result is a **404
 * `og:image` on every non-default locale with `seo:check` green**, because that
 * check asserts the tag is present, not that it resolves.
 *
 * Stripping the locale on BOTH sides collapses them onto one image per page,
 * shared across locales. That is the honest current state: nothing in the OG
 * template reads the active locale, so a per-locale image would be N identical
 * files. Localized OG imagery is a separate change, and it is this function plus
 * `getOGImagePath` that would carry it — together, never one alone.
 */
export function ogRouteKeyFromGlobKey(globKey: string, locales: readonly string[]): string {
  const relative = globKey.replace(/^\//, '').replace(/^src\/pages\//, '');
  return routeKeyFromGlobKey(`${PAGES_PREFIX}${stripLocalePrefix(relative, locales)}`);
}

/**
 * The `getStaticPaths` entries for the OG image route: one per distinct OG route
 * key, never two.
 *
 * The dedupe buys a DETERMINISTIC WINNER, not a build. Astro does not reject
 * duplicate `getStaticPaths` params: measured on Astro 7.1.3, a build returning
 * three entries for route `index` exits 0, emits exactly one image, and prints
 * one warning per dropped duplicate — "Could not render `/og/index.png` from
 * route `/og/[...route].png` as it conflicts with higher priority route".
 *
 * What it does not do is let you predict WHICH source rendered. The day a second
 * locale gets a real translated page — `src/pages/de/index.astro` beside
 * `src/pages/en/index.astro` — both map to the OG route key `index`, and without
 * this dedupe the surviving entry is decided by `import.meta.glob` order. That
 * ordering has nothing to do with the default locale: with `de`/`en`/`fr` the
 * image was built from `fr`'s metadata, and adding a fourth locale would move it
 * again, silently. (7.1.3 keeps the LAST duplicate; that is a measurement, not a
 * documented contract, so it is not something to depend on either.)
 *
 * Ranking by locale prefix and keeping the first makes the DEFAULT locale's
 * source win — the one guaranteed to exist — and takes the warnings with it.
 *
 * So: a green build without this function is not evidence it is redundant. A
 * green build is precisely what deleting it produces.
 */
export function ogStaticPathEntries(
  sources: Record<string, PageMetaSource>,
  i18n: LocaleDeclaration,
): { route: string; source: PageMetaSource; globKey: string }[] {
  const byRoute = new Map<string, { route: string; source: PageMetaSource; globKey: string }>();
  const prefixes = pagePrefixes(i18n.defaultLocale, i18n.locales);

  const ranked = Object.entries(sources).sort(
    ([a], [b]) => prefixRank(a, prefixes) - prefixRank(b, prefixes),
  );

  for (const [globKey, source] of ranked) {
    const route = ogRouteKeyFromGlobKey(globKey, i18n.locales);
    if (!byRoute.has(route)) byRoute.set(route, { route, source, globKey });
  }

  return [...byRoute.values()];
}

/** Position of a glob key's locale prefix in `prefixes`; unknown sorts last. */
function prefixRank(globKey: string, prefixes: readonly string[]): number {
  const relative = globKey.replace(/^\//, '').replace(/^src\/pages\//, '');
  const index = prefixes.findIndex((prefix) => prefix !== '' && relative.startsWith(prefix));
  return index === -1 ? prefixes.length : index;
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
 * The route param carries NO locale — `ogRouteKeyFromGlobKey` strips it, so
 * `/og/index.png` is the one image the German and English home pages share. The
 * source it resolves to is therefore looked for under each `pagePrefixes`
 * entry in turn, the default locale ahead of the rest.
 *
 * @returns Both the resolved metadata source and its glob key, or undefined.
 */
export function resolvePageKey(
  route: string,
  sources: Record<string, PageMetaSource>,
  i18n: LocaleDeclaration,
): PageKeyResult | undefined {
  // Remove .png suffix if present (Astro strips it via the param, but be safe).
  // A caller that passes a still-localized route ("en/index") is tolerated
  // rather than missed: the prefix sweep below would look for "en/en/index".
  const cleanRoute = stripLocalePrefix(route.replace(/\.png$/, ''), i18n.locales);

  const slash = cleanRoute.lastIndexOf('/');
  const dir = slash >= 0 ? cleanRoute.slice(0, slash + 1) : '';
  const base = slash >= 0 ? cleanRoute.slice(slash + 1) : cleanRoute;

  for (const prefix of pagePrefixes(i18n.defaultLocale, i18n.locales)) {
    // `.meta.ts` sibling of a same-named `.astro` page.
    const metaKey = `${PAGES_PREFIX}${prefix}${dir}_${base}.meta.ts`;
    if (sources[metaKey]) return { source: sources[metaKey], globKey: metaKey };

    // Directory-index `.meta.ts` (e.g. "blog" -> /src/pages/en/blog/_index.meta.ts).
    const metaIndexKey = `${PAGES_PREFIX}${prefix}${cleanRoute}/_index.meta.ts`;
    if (sources[metaIndexKey]) return { source: sources[metaIndexKey], globKey: metaIndexKey };

    // Native `.md` / `.mdx` frontmatter.
    for (const ext of ['.md', '.mdx']) {
      const mdKey = `${PAGES_PREFIX}${prefix}${cleanRoute}${ext}`;
      if (sources[mdKey]) return { source: sources[mdKey], globKey: mdKey };
    }
  }

  return undefined;
}
