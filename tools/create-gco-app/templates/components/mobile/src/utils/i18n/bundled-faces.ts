/**
 * The faces that draw text in a language, by the script it is written in.
 *
 * Line height is not set here: no text is set below 1.5 in any script (PD-253,
 * "No tight spacing"), and text with no line height of its own keeps its
 * face's. `tests/line-height-floor.unit.test.ts` holds that rule over `src/`.
 */

/**
 * The font faces the app bundles, by the ISO 15924 script whose text they draw,
 * each a path from the app's root (`assets/fonts/<face>.ttf`) or a face file in
 * an installed package
 * (`@expo-google-fonts/hanken-grotesk/400Regular/HankenGrotesk_400Regular.ttf`).
 * A script with no entry is drawn by the platform's system font.
 *
 * The template bundles no face, so this is empty. A project that adds one lists
 * it here: `tests/font-coverage.unit.test.ts` fails on a face under `assets/`,
 * or one a module under `src/` imports or requires, that is not listed, and
 * checks that each listed face has a glyph for every character the script's
 * languages print: catalog text and formatter output alike (French's U+202F
 * among them). A face embedded only through the `expo-font` config plugin is
 * not found that way; list it here by hand.
 */
export const BUNDLED_FACES: Readonly<Record<string, readonly string[]>> = {};

/**
 * Characters a script's bundled faces leave to the platform's fallback face on
 * purpose, by script: each a single character, with the reason beside it.
 * `tests/font-coverage.unit.test.ts` fails on an entry no face lacks.
 */
export const FALLBACK_ALLOWED: Readonly<Record<string, readonly string[]>> = {};
