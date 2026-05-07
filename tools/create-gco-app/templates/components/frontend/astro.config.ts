import react from '@astrojs/react';
import sitemap from '@astrojs/sitemap';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'astro/config';
import browserslist from 'browserslist';
import { browserslistToTargets } from 'lightningcss';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { visualizer } from 'rollup-plugin-visualizer';
import { mergeConfig } from 'vite';

import pkg from './package.json';
import { resolveDevProxy } from './src/config/dev-proxy';
import { modeConfig } from './src/config/frontend-mode.ts';

// Site URL configuration from package.json
function resolveSiteUrl(): string {
  const productionUrl = pkg.config.PROD_SITE_URL;

  if (!productionUrl) {
    console.warn(
      '⚠️ PROD_SITE_URL not set in package.json config - using fallback https://your-domain.com URL',
    );
    console.warn('→ Add PROD_SITE_URL to package.json config section');
  }

  return productionUrl || 'https://your-domain.com';
}

const siteUrl = resolveSiteUrl();

// https://astro.build/config
export default defineConfig({
  site: siteUrl,
  ...modeConfig.astro,
  integrations: [react(), sitemap()],
  vite: mergeConfig(
    {
      resolve: {
        alias: {
          '@': path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'src'),
          '#pkg': path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'package.json'),
        },
      },
      server: {
        // Proxy /api/* to the local API server when running standalone
        // (`STANDALONE_DEV=true`, i.e. `pnpm dev` without Docker Compose).
        // When using Docker Compose, Traefik handles /api routing and
        // this proxy is skipped.
        proxy: process.env['STANDALONE_DEV'] ? resolveDevProxy() : {},
      },
      css: {
        transformer: 'lightningcss',
        lightningcss: {
          targets: browserslistToTargets(browserslist('extends browserslist-config-baseline')),
        },
      },
      build: {
        cssMinify: 'lightningcss',
      },
      optimizeDeps: {
        // Vite's dependency scanner skips .astro frontmatter, so npm packages
        // imported only in .astro files are discovered mid-request. This triggers
        // re-optimization and a workerd program reload that corrupts React state.
        // Pre-include in both client and SSR environments to cover static and
        // SSR Workers modes.
        include: ['astro-seo'],
      },
      ssr: {
        optimizeDeps: {
          include: ['astro-seo'],
        },
      },
      plugins: [
        // eslint-disable-next-line @typescript-eslint/no-unsafe-call -- Tailwind Vite plugin is untyped but safe to invoke
        tailwindcss(),
        visualizer({
          filename: '.performance/bundle-analysis.html',
          open: false,
          gzipSize: true,
          brotliSize: true,
        }),
      ],
    },
    modeConfig.vite,
  ),
});
