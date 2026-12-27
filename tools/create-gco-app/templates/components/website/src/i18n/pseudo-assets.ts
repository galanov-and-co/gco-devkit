import type { AstroIntegration } from 'astro';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { buildOutputMode, SSR_ASSETS } from '../config/build-output.ts';
import { LOCALES, USER_FACING_LOCALES } from './locales.ts';

const PSEUDO_LOCALES = LOCALES.filter(
  (locale) => !(USER_FACING_LOCALES as readonly string[]).includes(locale),
);

/** Every language the SSR build under `root` serves: production leaves the pseudo-locales out. */
export function builtLocales(root: string): readonly string[] {
  return buildOutputMode(root) === 'production' ? USER_FACING_LOCALES : LOCALES;
}

/** `gco-i18n sync`'s `.assetsignore` without the lines that keep the pseudo-locales' files out of an upload. */
export function withoutPseudoLines(source: string): string {
  return source
    .split('\n')
    .filter(
      (line) =>
        !PSEUDO_LOCALES.some((tag) => line.includes(`/${tag}/`) || line.endsWith(`/${tag}.json`)),
    )
    .join('\n');
}

/**
 * Uploads the pseudo-locales' catalogs with every SSR build but the production one: the Worker renders their pages
 * from them (`server-t/ssr-workers.ts`).
 */
export function pseudoAssetsOutsideProduction(): AstroIntegration {
  let root: string | undefined;
  return {
    name: 'pseudo-assets-outside-production',
    hooks: {
      'astro:config:done': ({ config }) => {
        root = config.output === 'server' ? fileURLToPath(config.root) : undefined;
      },
      'astro:build:done': async () => {
        if (root === undefined || buildOutputMode(root) === 'production') return;
        const file = path.join(root, SSR_ASSETS, '.assetsignore');
        await writeFile(file, withoutPseudoLines(await readFile(file, 'utf8')));
      },
    },
  };
}
