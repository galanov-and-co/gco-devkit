import { metaSiblingForAstroKey, routeKeyFromGlobKey } from '@/og/shared/resolve-page-key.ts';

/**
 * Route keys that intentionally have NO OG image and therefore need no
 * `_<page>.meta.ts` sibling. Add a page's route key here to opt it out of the
 * build-time OG-metadata invariant (e.g. a bare redirect or a 404 page).
 *
 * EMPTY, and deliberately so under locale-prefixed routing: the site root is
 * `public/index.html`, a static asset rather than a page, so the one route that
 * would need an exemption never reaches this invariant. Do not add `index` here
 * "to be safe" — every `.astro` page in `src/pages/` today is a real page that
 * must keep its metadata.
 *
 * Keys here are `routeKeyFromGlobKey` keys, which KEEP the locale prefix
 * (`src/pages/en/about.astro` is `en/about`). `ogRouteKeyFromGlobKey`, the
 * locale-stripped one, addresses the emitted image and is never right for this
 * set — a key from it would exempt the same page in every locale at once.
 */
export const OG_EXEMPT_ROUTES: ReadonlySet<string> = new Set<string>([]);

/**
 * Build-time invariant: every `.astro` page under `src/pages` must have a
 * co-located `_<page>.meta.ts` sibling (or be listed in `OG_EXEMPT_ROUTES`).
 *
 * Runs where the OG metadata is consumed (the OG endpoints), not as a separate
 * script, so adding a page without its meta module fails the build loudly
 * instead of silently shipping a blank OG image. Markdown/MDX pages carry native
 * frontmatter and are exempt.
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
      `OG metadata missing for page "${pageKey}". Create a sibling "${sibling}" ` +
        'exporting `export const meta = { title, description } satisfies PageMeta`, ' +
        `or add "${route}" to OG_EXEMPT_ROUTES in src/og/shared/assert-page-meta.ts ` +
        'if this page intentionally has no OG image.',
    );
  }
}
