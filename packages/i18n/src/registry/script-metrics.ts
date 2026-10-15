/**
 * What text in a language needs of its type: the script it is written in, and
 * the line height no text may be set below.
 */
import { getLanguage, getPseudoLocale } from './languages.js';

/**
 * The line height (a multiple of the font size) below which no text is set, in
 * any script (PD-253, "No tight spacing"). Text with no line height of its own
 * keeps its face's.
 *
 * iOS pins a line to its line height and, when that is below the face's own
 * height, takes the whole shortfall off the top of the first line, so whatever
 * a glyph sets above the cap height falls outside the text's frame (React
 * Native's `RCTApplyBaselineOffsetForRange`). Which text clips depends on the
 * glyph, not on the script: Devanagari and Thai marks were cut at display line
 * heights of 1.02 to 1.14 em (galanov-and-co/nightale#335), and so was the
 * acute of Portuguese "É" in Latin text (step 17.17 of the AI-first
 * localization plan, 2026-10-15).
 *
 * The figure is the web's script-class fixture (create-gco-app's frontend
 * template, `tests/vrt/script-classes.vrt.test.ts`), where Thai and Myanmar are
 * clipped at 1 and whole at 1.5, and nightale's prose tiers, which draw
 * Devanagari and Thai whole at 1.5 on iOS.
 */
export const LINE_HEIGHT_FLOOR = 1.5;

/** The ISO 15924 script a registry language or pseudo-locale is written in, or `undefined` for any other tag. */
export function scriptOf(code: string): string | undefined {
  return getLanguage(code)?.script ?? getPseudoLocale(code)?.script;
}
