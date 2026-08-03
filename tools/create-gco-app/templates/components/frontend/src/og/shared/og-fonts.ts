import { readFileSync } from 'node:fs';
import path from 'node:path';

import type { FontDefinition } from '@/og/shared/og-config.ts';

/**
 * Load bundled Roboto font files at build time using Node.js readFileSync.
 * This function is intended for static mode only — it runs at build time,
 * not in the browser or Cloudflare Workers runtime.
 *
 * @param fontsDir - Optional override for the fonts directory path (used in tests)
 * @returns Array of FontDefinition objects for Regular (400) and Bold (700) weights
 */
export function loadBundledFonts(fontsDir?: string): FontDefinition[] {
  // CJK cliff: these Roboto files cover Latin only. Before declaring a locale
  // in another script, supply it here and update `i18n/font-coverage.ts`; the
  // generated OG image must cover every declared locale's script.
  // Resolves fonts from the project root (process.cwd() = frontend/ during build).
  // This works at build time when Astro compiles the static endpoints.
  const dir = fontsDir ?? path.resolve(process.cwd(), 'src/assets/fonts');

  const regularData = readFileSync(`${dir}/roboto-400.ttf`);
  const boldData = readFileSync(`${dir}/roboto-700.ttf`);

  return [
    { name: 'Roboto', data: regularData, weight: 400, style: 'normal' as const },
    { name: 'Roboto', data: boldData, weight: 700, style: 'normal' as const },
  ];
}
