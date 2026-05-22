import type { Page } from '@/utils/og-image-options.ts';

export interface PageKeyResult {
  page: Page;
  globKey: string;
}

/**
 * Convert a URL route parameter (e.g. "about" or "blog/post") back to the
 * glob key format used by import.meta.glob (e.g. "/src/pages/about.astro").
 *
 * The catch-all route receives the path segment after /og/ and before .png.
 * For example: /og/login.png -> route="login" -> key="/src/pages/login.astro"
 *              /og/blog/post.png -> route="blog/post" -> key="/src/pages/blog/post.astro"
 *              /og/index.png -> route="index" -> key="/src/pages/index.astro"
 *
 * @returns Both the resolved Page and its glob key, or undefined if not found
 */
export function resolvePageKey(
  route: string,
  pages: Record<string, Page>,
): PageKeyResult | undefined {
  // Remove .png suffix if present (Astro strips it via the param, but be safe)
  const cleanRoute = route.replace(/\.png$/, '');

  // Try direct file match first (e.g. "login" -> "/src/pages/login.astro")
  const directKey = `/src/pages/${cleanRoute}.astro`;
  if (pages[directKey]) return { page: pages[directKey], globKey: directKey };

  // Try directory index match (e.g. "blog/posts" -> "/src/pages/blog/posts/index.astro")
  const indexKey = `/src/pages/${cleanRoute}/index.astro`;
  if (pages[indexKey]) return { page: pages[indexKey], globKey: indexKey };

  // Try .md and .mdx extensions
  for (const ext of ['.md', '.mdx']) {
    const mdKey = `/src/pages/${cleanRoute}${ext}`;
    if (pages[mdKey]) return { page: pages[mdKey], globKey: mdKey };
  }

  return undefined;
}
