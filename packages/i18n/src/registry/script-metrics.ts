/**
 * What a script needs of a line's height: whether text in it may be set below
 * {@link LINE_HEIGHT_FLOOR}.
 *
 * The rule is fail-safe: a line height below 1.5 only on text in a script
 * measured to clear it; every other script keeps its face's own line height.
 * A script nobody measured counts as tall, so a new language starts safe.
 */
import { getLanguage, getPseudoLocale } from './languages.js';

/**
 * The line height (a multiple of the font size) at or above which text in any
 * script is set whole. Below it, only {@link TIGHT_LEADING_SCRIPTS}.
 *
 * The figure is the web's script-class fixture (create-gco-app's frontend
 * template, `tests/vrt/script-classes.vrt.test.ts`), where Thai and Myanmar are
 * clipped at 1 and whole at 1.5, and nightale's prose tiers, which draw
 * Devanagari and Thai whole at 1.5 on iOS.
 */
export const LINE_HEIGHT_FLOOR = 1.5;

/**
 * The scripts measured to clear tight leading: text in them was drawn whole,
 * marks included, at display line heights of 1.02 to 1.14 em.
 *
 * Measured on 2026-10-15 (step 17.17 of the AI-first localization plan,
 * galanov-and-co/nightale#335) on nightale's release build, React Native
 * 0.86.2, on the iPhone 17 simulator under iOS 26.5, first screen of each
 * shipped language: `vi`, `en`, `fr`, `de`, `es`, `it`, `pt`, `id`, `pl` and
 * `tr` (Latn), `ru` (Cyrl), `ar` and `fa` (Arab), `ja` (Jpan), `ko` (Kore),
 * `zh-Hans` (Hans) and `zh-Hant` (Hant) whole; `hi` (Deva) and `th` (Thai) had
 * the marks of the first line cut. iOS pins a line to its line height and,
 * when that is below the declared font's own height, takes the whole shortfall
 * off the top of the first line, so a fallback face's tall marks fall outside
 * the text's frame (React Native's `RCTApplyBaselineOffsetForRange`).
 *
 * Every script not listed is tall: Deva and Thai as measured, and every one
 * unmeasured (Beng, Gujr, Guru, Khmr, Knda, Laoo, Mlym, Mymr, Orya, Sinh, Taml,
 * Telu, Tibt among the registry's). Adding a script here takes a measurement of
 * its own.
 */
export const TIGHT_LEADING_SCRIPTS: readonly string[] = Object.freeze([
  'Latn',
  'Cyrl',
  'Arab',
  'Jpan',
  'Kore',
  'Hans',
  'Hant',
]);

/** The ISO 15924 script a registry language or pseudo-locale is written in, or `undefined` for any other tag. */
export function scriptOf(code: string): string | undefined {
  return getLanguage(code)?.script ?? getPseudoLocale(code)?.script;
}

/**
 * Whether text in `script` must keep a line height of at least
 * {@link LINE_HEIGHT_FLOOR}: every script but {@link TIGHT_LEADING_SCRIPTS},
 * an unknown one (`undefined`) included.
 */
export function isTallScript(script: string | undefined): boolean {
  return script === undefined || !TIGHT_LEADING_SCRIPTS.includes(script);
}
