import { Resvg } from '@resvg/resvg-js';
import type { APIRoute, GetStaticPaths } from 'astro';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { ReactNode } from 'react';
import satori from 'satori';
import { html } from 'satori-html';

import pkg from '#pkg';
import { DEFAULT_LOCALE, LOCALES } from '@/i18n/locales.ts';
import { assertEveryAstroPageHasMeta } from '@/og/shared/assert-page-meta.ts';
import { OG_HEIGHT, OG_WIDTH } from '@/og/shared/og-config.ts';
import { loadBundledFonts } from '@/og/shared/og-fonts.ts';
import { buildOGImageHTML } from '@/og/shared/og-template.ts';
import { ogStaticPathEntries } from '@/og/shared/resolve-page-key.ts';
import { type PageMetaSource, getOGPageMetadata } from '@/utils/og-image-options.ts';

/**
 * Load the logo from public/ as a base64 data URL for use in satori.
 * Satori cannot fetch external URLs at build time, so we embed the logo inline.
 */
function loadLogoDataUrl(): string {
  const logoPath = path.resolve(process.cwd(), 'public/logo.png');
  try {
    const logoData = readFileSync(logoPath);
    return `data:image/png;base64,${logoData.toString('base64')}`;
  } catch {
    // Logo not found — return empty string; template will omit the logo
    return '';
  }
}

/**
 * Eagerly load page metadata sources at module level: co-located
 * `_<page>.meta.ts` modules (for `.astro` pages) plus native `.md`/`.mdx`
 * frontmatter. Keys look like "/src/pages/_index.meta.ts" or "/src/pages/guide.md".
 */
const metaModules = import.meta.glob<PageMetaSource>('/src/pages/**/*.meta.ts', { eager: true });
const mdModules = import.meta.glob<PageMetaSource>('/src/pages/**/*.{md,mdx}', { eager: true });
const sources: Record<string, PageMetaSource> = { ...metaModules, ...mdModules };

// Build-time invariant: fail the build if any `.astro` page lacks a sibling meta.
// Keys only (lazy glob) — the `.astro` modules are never imported here.
assertEveryAstroPageHasMeta(
  Object.keys(import.meta.glob('/src/pages/**/*.{astro,md,mdx}')),
  Object.keys(metaModules),
);

export const getStaticPaths: GetStaticPaths = () => {
  // Route keys are LOCALE-STRIPPED and deduped: one image per page, shared by
  // every locale that page is served in. Keying on the raw glob key instead
  // emits `/og/en.png` only, while every locale's `og:image` tag points at
  // `/og/<its-locale>.png` — a 404 on each one, with `seo:check` still green.
  return ogStaticPathEntries(sources, { defaultLocale: DEFAULT_LOCALE, locales: LOCALES }).map(
    ({ route, source }) => ({
      params: { route },
      props: { source, route },
    }),
  );
};

export const GET: APIRoute = async ({ props }) => {
  const { source, route } = props as { source: PageMetaSource; route: string };

  const metadata = getOGPageMetadata(route, source, pkg.config);

  // Load logo as a base64 data URL (avoids network fetch at build time)
  const logoUrl = loadLogoDataUrl();

  const htmlString = buildOGImageHTML({
    title: metadata.title,
    description: metadata.description,
    logoUrl,
  });

  // Convert HTML string to satori-compatible VDOM.
  // Cast required: satori-html returns VNode; satori's type expects ReactNode.
  const markup = html(htmlString) as unknown as ReactNode;

  // Load bundled fonts at build time (Node.js only). CJK cliff: the current
  // Roboto set is Latin-only; keep it aligned with i18n/font-coverage.ts.
  const fonts = loadBundledFonts();

  // Render HTML to SVG using satori
  const svg = await satori(markup, {
    width: OG_WIDTH,
    height: OG_HEIGHT,
    fonts,
  });

  // Convert SVG to PNG using resvg
  const resvg = new Resvg(svg, {
    font: { loadSystemFonts: false },
    fitTo: { mode: 'original' },
  });
  const pngData = resvg.render();
  // asPng() returns a Node.js Buffer; convert to Uint8Array for the web Response API
  const pngBuffer = new Uint8Array(pngData.asPng());

  return new Response(pngBuffer, {
    status: 200,
    headers: {
      'Content-Type': 'image/png',
      'Cache-Control': 'public, max-age=31536000, immutable',
    },
  });
};
