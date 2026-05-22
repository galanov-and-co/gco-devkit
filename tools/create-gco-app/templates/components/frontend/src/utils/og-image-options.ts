/**
 * OG Image page metadata extraction utility for OG image generation
 *
 * Extracts title and description from page frontmatter for OG image generation.
 * The visual rendering (HTML/CSS template, fonts, colors) lives in the OG route handler.
 */

export interface PageFrontmatter {
  title?: string;
  description?: string;
}

export interface Page {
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
 * Extract page metadata for OG image generation
 * @param path - Page path (used for determining if it's the index page)
 * @param page - Page object with optional frontmatter
 * @param projectConfig - Project configuration containing PROJECT_NAME
 * @returns Page title and description for OG image rendering
 */
export function getOGPageMetadata(
  path: string,
  page: Page,
  projectConfig: ProjectConfig,
): OGPageMetadata {
  const title: string =
    page.frontmatter?.title || (path === 'src/pages/index.astro' ? projectConfig.PROJECT_NAME : '');
  const description: string = page.frontmatter?.description || '';

  return { title, description };
}
