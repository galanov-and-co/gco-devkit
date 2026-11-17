import { Resvg } from '@resvg/resvg-js';
import type { APIRoute, GetStaticPaths } from 'astro';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { ReactNode } from 'react';
import satori from 'satori';
import { html } from 'satori-html';

import { assertEveryAstroPageHasMeta } from '@/og/shared/assert-page-meta.ts';
import { OG_HEIGHT, OG_IMAGE_ROUTE, OG_WIDTH } from '@/og/shared/og-config.ts';
import { buildOGImageHTML } from '@/og/shared/og-template.ts';

/**
 * The logo from public/ as a base64 data URL: satori cannot fetch at build time. An empty string when the file is
 * missing, and the image is the gradient alone.
 */
function loadLogoDataUrl(): string {
  const logoPath = path.resolve(process.cwd(), 'public/logo.png');
  try {
    return `data:image/png;base64,${readFileSync(logoPath).toString('base64')}`;
  } catch {
    return '';
  }
}

// Build-time invariant: every `.astro` page has its meta module. Keys only (lazy globs): no module is imported.
assertEveryAstroPageHasMeta(
  Object.keys(import.meta.glob('/src/pages/**/*.{astro,md,mdx}')),
  Object.keys(import.meta.glob('/src/pages/**/*.meta.ts')),
);

export const getStaticPaths: GetStaticPaths = () => [{ params: { route: OG_IMAGE_ROUTE } }];

export const GET: APIRoute = async () => {
  // Cast required: satori-html returns VNode; satori's type expects ReactNode.
  const markup = html(buildOGImageHTML(loadLogoDataUrl())) as unknown as ReactNode;

  // No fonts: the image carries no text.
  const svg = await satori(markup, { width: OG_WIDTH, height: OG_HEIGHT, fonts: [] });

  const png = new Resvg(svg, { font: { loadSystemFonts: false }, fitTo: { mode: 'original' } })
    .render()
    .asPng();

  return new Response(new Uint8Array(png), {
    status: 200,
    headers: {
      'Content-Type': 'image/png',
      'Cache-Control': 'public, max-age=31536000, immutable',
    },
  });
};
