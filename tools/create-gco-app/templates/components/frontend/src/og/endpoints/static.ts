import { Resvg } from '@resvg/resvg-js';
import type { APIRoute, GetStaticPaths } from 'astro';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { ReactNode } from 'react';
import satori from 'satori';
import { html } from 'satori-html';

import pkg from '#pkg';
import { OG_HEIGHT, OG_WIDTH } from '@/og/shared/og-config.ts';
import { loadBundledFonts } from '@/og/shared/og-fonts.ts';
import { buildOGImageHTML } from '@/og/shared/og-template.ts';
import { type Page, getOGPageMetadata } from '@/utils/og-image-options.ts';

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
 * Eagerly load all pages at module level to build a list for getStaticPaths.
 * Keys are glob paths like "/src/pages/index.astro", "/src/pages/about.astro", etc.
 */
const pages = import.meta.glob<Page>('/src/pages/**/*.{astro,md,mdx}', { eager: true });

export const getStaticPaths: GetStaticPaths = () => {
  return Object.entries(pages).map(([globKey, page]) => {
    // Strip leading "/" and "src/pages/" prefix, and the file extension
    const withoutLeadingSlash = globKey.replace(/^\//, '');
    // e.g. "src/pages/index.astro" -> "index"
    // e.g. "src/pages/blog/post.astro" -> "blog/post"
    const route = withoutLeadingSlash
      .replace(/^src\/pages\//, '')
      .replace(/\.(astro|md|mdx)$/, '')
      // directory index.astro -> strip "/index" suffix
      .replace(/\/index$/, '')
      // handle bare "index" (home page)
      .replace(/^index$/, 'index');

    return {
      params: { route },
      props: { page, globKey },
    };
  });
};

export const GET: APIRoute = async ({ props }) => {
  const { page, globKey } = props as { page: Page; globKey: string };

  // Strip leading "/" from glob key before getOGPageMetadata
  // (which expects "src/pages/index.astro" without leading slash)
  const cleanGlobKey = globKey.replace(/^\//, '');

  const metadata = getOGPageMetadata(cleanGlobKey, page, pkg.config);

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

  // Load bundled fonts at build time (Node.js only)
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
