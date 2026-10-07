import type { AstroIntegration } from 'astro';
import { rename } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

/**
 * Where a static build's `.assetsignore` must end up, or `undefined` when it is already there. Wrangler reads the
 * file at the root of `[assets] directory`, which is `dist/` in `wrangler.static.template.toml`. With two or more
 * frontends `outDir` is `dist/<name>/`, so Astro copies `public/.assetsignore` one level too deep, wrangler never
 * reads it, and the pseudo-locale pages and catalogs upload (decisions.md PD-114).
 */
export function assetsIgnoreTarget(root: URL, outDir: URL): URL | undefined {
  const assetsRoot = new URL('dist/', root);
  return assetsRoot.href === outDir.href ? undefined : new URL('.assetsignore', assetsRoot);
}

/**
 * Moves a static build's `.assetsignore` to the root of the assets directory. An SSR build is left alone:
 * `@astrojs/cloudflare` points its `wrangler.json` at the build's client directory, where the file already lands.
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
