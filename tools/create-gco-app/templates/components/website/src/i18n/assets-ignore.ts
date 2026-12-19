import type { AstroIntegration } from 'astro';
import { rename } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

/**
 * Where a static build's `.assetsignore` must end up, or `undefined` when it stays in `outDir`. Wrangler reads the
 * file at the root of `[assets] directory`, which is `dist/` in `wrangler.static.template.toml`. With two or more
 * websites `outDir` is `dist/<name>/`, so Astro copies `public/.assetsignore` one level too deep, wrangler never
 * reads it, and the pseudo-locale pages and catalogs upload. Only a build inside `dist/` moves
 * its file: any other `outDir`, such as a test build into `.integration-builds/<tmp>/`, deploys nothing and keeps
 * its own.
 */
export function assetsIgnoreTarget(root: URL, outDir: URL): URL | undefined {
  const assetsRoot = new URL('dist/', root);
  const insideAssetsRoot =
    outDir.href !== assetsRoot.href && outDir.href.startsWith(assetsRoot.href);
  return insideAssetsRoot ? new URL('.assetsignore', assetsRoot) : undefined;
}

/**
 * Moves the `.assetsignore` of a static build inside `dist/` to the root of the assets directory. An SSR build is
 * left alone: `@astrojs/cloudflare` writes the file at the root of the Build Output's assets
 * (`.cloudflare/output/v1/workers/default/assets/`), under a `base` too, which is where `cf` reads it.
 */
export function assetsIgnoreAtAssetsRoot(): AstroIntegration {
  let target: URL | undefined;
  return {
    name: 'assets-ignore-at-assets-root',
    hooks: {
      'astro:config:done': ({ config }) => {
        target =
          config.output === 'static' ? assetsIgnoreTarget(config.root, config.outDir) : undefined;
      },
      'astro:build:done': async ({ dir }) => {
        if (target === undefined) return;
        await rename(fileURLToPath(new URL('.assetsignore', dir)), fileURLToPath(target));
      },
    },
  };
}
