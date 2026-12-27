import type { AstroIntegration } from 'astro';
import { rename, rmdir } from 'node:fs/promises';

/**
 * Builds `src/pages/404.astro` in every language of a static site: `<locale>/404.html`. For an address with no page
 * Cloudflare answers with the nearest `404.html` above it, so `/de/nowhere` gets the German one. A server reads the
 * language from the address and needs no files.
 */
export function notFoundPages(locales: readonly string[]): AstroIntegration {
  let pages: readonly string[] = [];
  return {
    name: 'not-found-pages',
    hooks: {
      'astro:config:setup': ({ config, injectRoute }) => {
        pages = config.output === 'static' ? locales : [];
        // From this file, not from Astro's root: the page checks serve a build with its folder as the root.
        const entrypoint = new URL('../pages/404.astro', import.meta.url);
        for (const locale of pages) injectRoute({ pattern: `/${locale}/404`, entrypoint });
      },
      // Astro writes `404.html` only for the page at the root, and `<locale>/404/index.html` for these.
      'astro:build:done': async ({ dir }) => {
        for (const locale of pages) {
          const folder = new URL(`${locale}/404/`, dir);
          await rename(new URL('index.html', folder), new URL(`${locale}/404.html`, dir));
          await rmdir(folder);
        }
      },
    },
  };
}
