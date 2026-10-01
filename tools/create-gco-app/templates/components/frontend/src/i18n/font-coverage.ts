/**
 * Scripts covered by the font family used in generated Open Graph images.
 *
 * Roboto's bundled and Google Fonts variants cover Latin only. Add a script
 * here only after every OG font loading path has been supplied a font that
 * covers it; `assertOGFontCoverage` keeps a newly declared market from silently
 * producing missing glyphs in social previews.
 */
import { localeScript } from './document-locale.ts';

export const OG_FONT_SCRIPTS = new Set(['Latn']);

/** Return the declared locale scripts that the OG font set does not cover. */
export function missingOGFontScripts(
  locales: readonly string[],
  coveredScripts: ReadonlySet<string> = OG_FONT_SCRIPTS,
): string[] {
  return [...new Set(locales.map(ogScript).filter((script) => !coveredScripts.has(script)))];
}

/** Fail the build-time image contract with the locales that require a font addition. */
export function assertOGFontCoverage(
  locales: readonly string[],
  coveredScripts: ReadonlySet<string> = OG_FONT_SCRIPTS,
): void {
  const missing = missingOGFontScripts(locales, coveredScripts);
  if (missing.length > 0) {
    throw new Error(`OG fonts do not cover declared scripts: ${missing.join(', ')}.`);
  }
}

/** A locale's script, or `Zzzz` (unknown) when it has none, so the gate fails closed. */
function ogScript(locale: string): string {
  return localeScript(locale) ?? 'Zzzz';
}
