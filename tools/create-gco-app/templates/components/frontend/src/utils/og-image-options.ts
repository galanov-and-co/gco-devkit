/**
 * OG Image page metadata resolution utility for OG image generation.
 *
 * Resolves { title, description } for a page from EITHER a co-located
 * `_<page>.meta.ts` module (`export const meta = {…} satisfies PageMeta`) or
 * native Markdown/MDX frontmatter. The visual rendering (HTML/CSS template,
 * fonts, colors) lives in the OG route handler.
 */

/**
 * OG metadata authored in a co-located `_<page>.meta.ts` module.
 *
 * `.astro` pages can no longer `export const frontmatter` (eslint-plugin-astro's
 * `no-exports-from-components`), so each page's OG metadata lives in a sibling
 * `.meta.ts` module that exports `meta satisfies PageMeta`.
 */
export interface PageMeta {
  title: string;
  description: string;
}

/** Native Markdown/MDX frontmatter shape (both fields optional). */
export interface PageFrontmatter {
  title?: string;
  description?: string;
}

/**
 * A globbed page-metadata source: either a `.meta.ts` module (exposing `meta`)
 * or an `.md`/`.mdx` module (exposing Astro's injected `frontmatter`).
 */
export interface PageMetaSource {
  meta?: PageMeta;
  frontmatter?: PageFrontmatter;
}

export interface ProjectConfig {
  PROJECT_NAME: string;
}

export interface OGPageMetadata {
  title: string;
  description: string;
}

/**
 * Resolve page metadata for OG image generation.
 *
 * @param routeKey - The page's route key (e.g. "index", "about", "blog/post").
 *   Used only to apply the index → PROJECT_NAME title fallback.
 * @param source - The globbed page module: a `.meta.ts` (`meta`) or an
 *   `.md`/`.mdx` module (`frontmatter`). An empty object yields the fallbacks.
 * @param projectConfig - Project configuration containing PROJECT_NAME.
 * @returns Page title and description for OG image rendering.
 */
export function getOGPageMetadata(
  routeKey: string,
  source: PageMetaSource,
  projectConfig: ProjectConfig,
): OGPageMetadata {
  const resolved = source.meta ?? source.frontmatter;
  const title: string = resolved?.title || (routeKey === 'index' ? projectConfig.PROJECT_NAME : '');
  const description: string = resolved?.description || '';

  return { title, description };
}
