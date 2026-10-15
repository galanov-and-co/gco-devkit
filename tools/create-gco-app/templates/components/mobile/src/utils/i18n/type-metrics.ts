/**
 * What text in a language needs of its type: the line height its script
 * clears, and the faces that draw it.
 *
 * Line height (PD-252, "1.5 floor, fail-safe"): a line height below 1.5 only on
 * text in a script measured to clear it; every other script keeps its face's
 * own line height. iOS pins a line to the height it is given and, when that is
 * below the face's own, takes the whole shortfall off the top of the first
 * line, so the marks a fallback face sets above Devanagari or Thai letters fall
 * outside the text's frame and are cut (galanov-and-co/nightale#335). The
 * scripts that clear tight leading are the registry's
 * (`TIGHT_LEADING_SCRIPTS`, `@galanov-and-co/i18n/registry`).
 *
 * At the template's defaults no class below 1.5 exists, so the helper changes
 * nothing. A design pass that adds one, a `--leading-*` token below 1.5 in
 * `src/global.css` or Tailwind's `leading-none`, `leading-tight` or
 * `leading-snug`, lists it in `TIGHT_LEADING_CLASSES` and passes the text's
 * classes through `withScriptMetrics`. `tests/type-metrics.unit.test.ts` fails
 * until both are done.
 */
import { isTallScript, scriptOf } from '@galanov-and-co/i18n/registry';

/**
 * The leading classes whose line height is below 1.5: Tailwind's own
 * (`leading-none` 1, `leading-tight` 1.25, `leading-snug` 1.375) and every
 * `--leading-*` token below 1.5 in `src/global.css`.
 * `tests/type-metrics.unit.test.ts` keeps this list equal to what those two
 * sources declare.
 */
export const TIGHT_LEADING_CLASSES: readonly string[] = [
  'leading-none',
  'leading-tight',
  'leading-snug',
];

/** A class without its variants (`ios:`, `dark:`) and its `!` important mark. */
function utilityOf(name: string): string {
  return (name.split(':').at(-1) ?? name).replace(/^!/, '');
}

/**
 * `classes` as text in `locale` wears them: without the tight leading classes
 * when the locale's script is tall, which is every script the registry has not
 * measured to clear them, an unknown tag's included. Classes are only removed,
 * never added, so the styling compiler meets no class it has not seen in the
 * source.
 */
export function withScriptMetrics(
  classes: string,
  locale: string,
  tight: readonly string[] = TIGHT_LEADING_CLASSES,
): string {
  if (!isTallScript(scriptOf(locale))) return classes;
  return classes
    .split(/\s+/)
    .filter((name) => name !== '' && !tight.includes(utilityOf(name)))
    .join(' ');
}

/**
 * The font faces the app bundles, by the ISO 15924 script whose text they draw,
 * each a path from the app's root (`assets/fonts/<face>.ttf`). A script with no
 * entry is drawn by the platform's system font.
 *
 * The template bundles no face, so this is empty. A project that adds one lists
 * it here, and `tests/font-coverage.unit.test.ts` then checks that the face has
 * a glyph for every character the script's languages print: catalog text and
 * formatter output alike (French's U+202F among them).
 */
export const BUNDLED_FACES: Readonly<Record<string, readonly string[]>> = {};

/**
 * Characters a script's bundled faces leave to the platform's fallback face on
 * purpose, by script: each a single character, with the reason beside it.
 * `tests/font-coverage.unit.test.ts` fails on an entry no face lacks.
 */
export const FALLBACK_ALLOWED: Readonly<Record<string, readonly string[]>> = {};
