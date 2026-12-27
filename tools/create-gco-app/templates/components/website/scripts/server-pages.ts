import type { AstroConfig, AstroIntegration, IntegrationResolvedRoute } from 'astro';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * The pages a build renders on request, for the sitemap.
 *
 * `@astrojs/sitemap` lists the pages a build prerendered and the routes that have a fixed path. In SSR mode
 * (`output: 'server'`) a `[locale]` page is neither, so the sitemap listed no page and the build wrote none. A page
 * whose one parameter is `locale` has one URL per language, and this module lists them; the sitemap's `filter`
 * then keeps the indexed ones, as it does for prerendered pages. A static build prerenders every page, so this lists
 * nothing there and the sitemap is what it was.
 *
 * A page with another parameter (`[locale]/blog/[slug]`) cannot be listed from its route: give its URLs to the
 * sitemap's `customPages` yourself. The build names each one it leaves out.
 *
 * An SSR build also writes the list, with every language the build serves, to {@link SERVER_PAGES_FILE}
 * in its output directory: `scripts/served-pages.ts` fetches those pages from the built Worker for the checks that
 * read pages. It is in the build output because a CI job that checks pages gets only `dist/`. A static build writes
 * no list, so its `dist/` is what it was.
 */

/**
 * Where an SSR build writes the URL of every page it renders on request: relative to Astro's `outDir` (`dist/` for
 * the only website, `dist/<name>/` for one of several), beside `client/` and `server/`, so neither serves it.
 */
export const SERVER_PAGES_FILE = 'server-pages.json';

/** The route fields this module reads: a subset of what Astro resolves, so a test can build one. */
export type PageRoute = Pick<
  IntegrationResolvedRoute,
  'type' | 'params' | 'isPrerendered' | 'origin' | 'pattern' | 'generate'
>;

/** Status pages: the sitemap never lists them (`@astrojs/sitemap` drops the prerendered ones by the same names). */
const STATUS_PAGE = /\/(?:404|500)\/?$/;

export interface ServerPageUrls {
  /** Absolute URLs, one per language of each listable page, as the sitemap's `customPages` takes them. */
  readonly urls: string[];
  /** Routes rendered on request that are not listed: a parameter besides `locale`. */
  readonly unlisted: string[];
}

/**
 * The URL of each language of each page rendered on request, under `base` on `site`, with a trailing slash where
 * the build writes directories (Astro's `build.format: 'directory'`, its default).
 */
export function serverPageUrls(
  routes: readonly PageRoute[],
  locales: readonly string[],
  config: Pick<AstroConfig, 'site' | 'base' | 'trailingSlash'> & {
    build: Pick<AstroConfig['build'], 'format'>;
  },
): ServerPageUrls {
  const urls: string[] = [];
  const unlisted: string[] = [];
  if (config.site === undefined) return { urls, unlisted };
  const base = config.base.endsWith('/') ? config.base : `${config.base}/`;
  const slash = config.trailingSlash !== 'never' && config.build.format === 'directory';
  for (const route of routes) {
    if (route.type !== 'page' || route.isPrerendered || route.origin !== 'project') continue;
    // A route with no parameter has one fixed path, which the sitemap lists itself.
    if (STATUS_PAGE.test(route.pattern) || route.params.length === 0) continue;
    if (route.params.length !== 1 || route.params[0] !== 'locale') {
      unlisted.push(route.pattern);
      continue;
    }
    for (const locale of locales) {
      const pathname = `${base}${route.generate({ locale }).replace(/^\//, '')}`;
      urls.push(
        new URL(slash && !pathname.endsWith('/') ? `${pathname}/` : pathname, config.site).href,
      );
    }
  }
  return { urls, unlisted };
}

/**
 * `urls`, which the sitemap is given as `customPages`, filled with {@link serverPageUrls} when the build starts, and
 * the integration that fills it. It must come before `sitemap()` in `integrations`: the sitemap reads `customPages`
 * when the build is done. In server output it then writes the pages in every language of `built`, called with the
 * project's root, to {@link SERVER_PAGES_FILE}.
 */
export function serverRenderedPages(
  locales: readonly string[],
  built: (root: string) => readonly string[],
): {
  urls: string[];
  integration: AstroIntegration;
} {
  const urls: string[] = [];
  let routes: readonly PageRoute[] = [];
  let config: AstroConfig | undefined;
  return {
    urls,
    integration: {
      name: 'server-rendered-pages',
      hooks: {
        'astro:config:done': ({ config: done }) => {
          config = done;
        },
        'astro:routes:resolved': ({ routes: resolved }) => {
          routes = resolved;
        },
        'astro:build:start': ({ logger }) => {
          if (config === undefined) return;
          const listed = serverPageUrls(routes, locales, config);
          urls.splice(0, urls.length, ...listed.urls);
          for (const pattern of listed.unlisted) {
            logger.warn(
              `${pattern} renders on request and the sitemap cannot list it: add its URLs to customPages.`,
            );
          }
        },
        // After the build, which empties the output directory first.
        'astro:build:done': () => {
          if (config?.output !== 'server') return;
          const outDir = fileURLToPath(config.outDir);
          const pages = serverPageUrls(routes, built(fileURLToPath(config.root)), config).urls;
          mkdirSync(outDir, { recursive: true });
          writeFileSync(
            path.join(outDir, SERVER_PAGES_FILE),
            `${JSON.stringify(pages, null, 2)}\n`,
          );
        },
      },
    },
  };
}
