import type { AstroIntegration } from 'astro';
import { readFile, writeFile } from 'node:fs/promises';
import { resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

/**
 * Keeps a website's staging pages out of search indexes when it shares its host with others.
 *
 * Cloudflare reads `_headers` only at the root of a Worker's assets directory. The `public/_headers`
 * of a website alone on its host lands there, but several websites on one host each build under
 * `dist/<name>/`, where Cloudflare ignores the file and serves it as a public asset instead.
 * This integration writes the rule to the assets root after the build: `dist/` in static mode,
 * the Build Output's assets directory in SSR mode. There the Cloudflare adapter writes its own `_headers`
 * first, so the rule is added to that file rather than replacing it.
 */
export function stagingNoindexHeaders(stagingSiteUrl: string | undefined): AstroIntegration {
  let base = '/';
  let client: URL | undefined;
  return {
    name: 'staging-noindex-headers',
    hooks: {
      // In SSR mode the Vite client environment writes the assets into the Build Output, which Astro's
      // `build.client` does not follow: read its output directory once the adapter has set it.
      'astro:config:setup': ({ config, updateConfig }) => {
        if (config.output !== 'server') return;
        updateConfig({
          vite: {
            plugins: [
              {
                name: 'staging-noindex-headers:client-dir',
                apply: 'build',
                enforce: 'post',
                configResolved(viteConfig) {
                  const outDir = viteConfig.environments['client']?.build.outDir;
                  if (outDir !== undefined)
                    client = pathToFileURL(`${resolve(viteConfig.root, outDir)}${sep}`);
                },
              },
            ],
          },
        });
      },
      'astro:config:done': ({ config }) => {
        base = config.base;
        if (config.output !== 'server') client = undefined;
        else client ??= config.build.client;
      },
      'astro:build:done': async ({ dir }) => {
        const rule = stagingNoindexRule(stagingSiteUrl, base);
        if (rule === undefined) return;
        if (client !== undefined) {
          const file = new URL('_headers', assetsRoot(client, base));
          const current = await readFile(file, 'utf-8').catch(() => '');
          await writeFile(file, withRule(current, rule), 'utf-8');
        } else {
          // `dir` is `dist/<name>/`; Astro cleans only that, so the root file is rewritten whole.
          await writeFile(new URL('../_headers', dir), rule, 'utf-8');
        }
      },
    },
  };
}

/**
 * The SSR assets root: the adapter moves the client output under the base
 * (`.cloudflare/output/v1/workers/default/assets/main/`), while the Worker's assets directory is the one above it.
 */
export function assetsRoot(client: URL, base: string): URL {
  const segments = base.split('/').filter((segment) => segment !== '');
  const suffix = `/${segments.join('/')}/`;
  return segments.length > 0 && client.pathname.endsWith(suffix)
    ? new URL('../'.repeat(segments.length), client)
    : client;
}

/** The rule for the staging host under `base`, or undefined when no valid staging URL is set. */
export function stagingNoindexRule(
  stagingSiteUrl: string | undefined,
  base: string,
): string | undefined {
  if (!stagingSiteUrl) return undefined;
  let origin: string;
  try {
    origin = new URL(stagingSiteUrl).origin;
  } catch {
    return undefined;
  }
  const prefix = base.replace(/^\/+|\/+$/g, '');
  return `${origin}/${prefix === '' ? '' : `${prefix}/`}*\n  X-Robots-Tag: noindex\n`;
}

/** `text` with `rule` appended after a blank line, unless it already holds it. */
export function withRule(text: string, rule: string): string {
  if (text.includes(rule)) return text;
  if (text.trim() === '') return rule;
  return `${text.replace(/\n*$/, '\n')}\n${rule}`;
}
