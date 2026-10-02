/**
 * A page's route key from an `import.meta.glob` key: the path under `src/pages/` without its extension, the `_`
 * of a `.meta.ts` module and a trailing `/index`.
 *
 *   /src/pages/[locale]/index.astro       -> [locale]
 *   /src/pages/[locale]/_index.meta.ts    -> [locale]
 *   /src/pages/[locale]/blog/post.astro   -> [locale]/blog/post
 *
 * `.meta.ts` modules are underscore-prefixed so Astro leaves them out of routing while they stay importable.
 */
export function routeKeyFromGlobKey(globKey: string): string {
  const relative = globKey.replace(/^\//, '').replace(/^src\/pages\//, '');
  const withoutExt = relative.replace(/\.meta\.ts$/, '').replace(/\.(astro|md|mdx)$/, '');
  const withoutMetaPrefix = withoutExt.replace(/(^|\/)_/, '$1');
  const route = withoutMetaPrefix.replace(/\/index$/, '');
  return route === '' ? 'index' : route;
}

/** The underscore-prefixed `.meta.ts` sibling of an `.astro` page's glob key. */
export function metaSiblingForAstroKey(astroKey: string): string {
  const slash = astroKey.lastIndexOf('/');
  const dir = astroKey.slice(0, slash + 1);
  const base = astroKey.slice(slash + 1).replace(/\.astro$/, '');
  return `${dir}_${base}.meta.ts`;
}

/**
 * Route keys of pages that need no `_<page>.meta.ts` sibling (a bare redirect, say). Add a page's
 * `routeKeyFromGlobKey` key to opt it out of the build-time invariant below.
 *
 * Only `500`: it is the route a server error renders through, answering an empty 500 with no page to describe
 * (`src/pages/500.astro`). The component root is answered by the locale router rather than an Astro page, so every
 * other `.astro` page in `src/pages/` is a real page whose title and description are messages.
 */
export const OG_EXEMPT_ROUTES: ReadonlySet<string> = new Set<string>(['500']);

/**
 * Build-time invariant: every `.astro` page under `src/pages` has a co-located `_<page>.meta.ts` sibling naming
 * its title and description messages (or is listed in `OG_EXEMPT_ROUTES`).
 *
 * Runs in the OG endpoint, which every build renders, so a page added without its meta module fails the build
 * instead of shipping without a description. Markdown/MDX pages carry native frontmatter and are exempt.
 *
 * @param pageKeys - glob keys from the pages glob (`.astro` / `.md` / `.mdx`).
 * @param metaKeys - glob keys from the `.meta.ts` glob.
 * @param exemptRoutes - route keys allowed to have no OG metadata.
 * @throws Error naming the exact missing `.meta.ts` file when a page lacks one.
 */
export function assertEveryAstroPageHasMeta(
  pageKeys: readonly string[],
  metaKeys: readonly string[],
  exemptRoutes: ReadonlySet<string> = OG_EXEMPT_ROUTES,
): void {
  const metaSet = new Set(metaKeys);

  for (const pageKey of pageKeys) {
    // Only `.astro` pages depend on a `.meta.ts` sibling; md/mdx carry frontmatter.
    if (!pageKey.endsWith('.astro')) continue;

    const sibling = metaSiblingForAstroKey(pageKey);
    if (metaSet.has(sibling)) continue;

    const route = routeKeyFromGlobKey(pageKey);
    if (exemptRoutes.has(route)) continue;

    throw new Error(
      `Page metadata missing for "${pageKey}". Create a sibling "${sibling}" ` +
        'exporting `export const meta = { description: (t) => t(…) } satisfies PageMeta`, ' +
        `or add "${route}" to OG_EXEMPT_ROUTES in src/og/shared/assert-page-meta.ts ` +
        'if this page intentionally has none.',
    );
  }
}
