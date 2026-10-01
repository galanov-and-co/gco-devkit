/**
 * The two facts the document root has to state about the active locale, derived
 * from the locale tag itself.
 *
 * `portfolio/rules/i18n.md` §5 requires `lang` AND `dir` on the document root, from
 * the active locale. `lang` is the tag, so it needs nothing computed; `dir` and
 * the Open Graph locale do.
 *
 * Both derivations go through `@galanov-and-co/i18n` rather than through a
 * hand-maintained language list: a script is the language registry's `script`
 * for a registry code, and otherwise CLDR's likely-subtags fill
 * (`maximizeLocale`); the territory is always the latter. The shared lint refuses
 * an inline `Intl` constructor (`portfolio/rules/i18n.md` §4), so no `Intl` object
 * is built here. A language list would be the thing that rots: `ckb`, `ug`, `yi`
 * and `dv` are all right-to-left and all easy to leave out of one. The SCRIPT list below does not
 * rot the same way — a script's direction is a property of the writing system,
 * so no entry needs revisiting because a project entered a new market. What the
 * list is scoped to, and what it deliberately leaves out, is stated on it.
 *
 * `Intl.Locale.prototype.getTextInfo()` would answer the direction question
 * directly and is deliberately not used: it is newer than the baseline these
 * projects target, TypeScript types it only under an `esnext` lib the shared
 * tsconfig does not enable, and its absence in a runtime is not a throw — a
 * missing method reached through a cast is a `TypeError` at render time, in
 * production, on the one locale nobody tested. `maximize()`, which
 * `maximizeLocale` wraps, is ES2020 and is present everywhere this code runs.
 *
 * Takes its locale as an ARGUMENT for the same reason `./locale-path.ts` does:
 * the project's declared locales live in a scaffolder-rendered module, and a
 * module that imports it can only be tested inside a generated project. Callers
 * pass the active locale — `BaseLayout.astro` passes Paraglide's `getLocale()`,
 * which is the locale the page's MESSAGES resolved in, so `lang` cannot claim a
 * language the copy is not written in.
 */
import { maximizeLocale } from '@galanov-and-co/i18n';
import { getLanguage } from '@galanov-and-co/i18n/registry';

/** The writing direction of a document. */
export type TextDirection = 'ltr' | 'rtl';

/**
 * The scripts of right-to-left languages in CURRENT USE.
 *
 * NOT every script Unicode encodes right-to-left. Classifying all 18,252
 * well-formed 2- and 3-letter language subtags with `getTextInfo()` as ground
 * truth turns up eighteen more — `Armi`, `Avst`, `Chrs`, `Cprt`, `Elym`,
 * `Khar`, `Lydi`, `Mani`, `Merc`, `Narb`, `Orkh`, `Ougr`, `Phli`, `Phnx`,
 * `Prti`, `Sarb`, `Sidt`, `Sogd` — every one of them historic or extinct
 * (Avestan, Phoenician, Old Turkic, Sogdian…). None is a market. Add one if a
 * project ever declares such a locale; the omission is deliberate, not a gap.
 *
 * Four entries here are never produced by `maximize()` from a bare language
 * subtag and would look like dead weight to a sweep that only tries those:
 * `ff` maximizes to `ff-Latn-SN`, `men` to `men-Latn-SL`. `Adlm`, `Aran`,
 * `Mend` and `Yezi` are carried by the EXPLICIT-script forms instead —
 * `ff-Adlm`, `ur-Aran`, `men-Mend`, `ku-Yezi` — and a tag's own script subtag
 * is what `maximize()` keeps. Those are the tags CLDR itself pairs with each
 * script (`und-Yezi` maximizes to `ku-Yezi-GE`); any language subtag would
 * "work", since the explicit script is kept regardless, which is exactly why
 * an arbitrary one makes a misleading example.
 *
 * `Aran` (Nastaliq) is also the one entry where this set and `getTextInfo()`
 * disagree: ICU reports every `Aran` form as `ltr`, which is wrong — Nastaliq
 * is a style of the Arabic script and is right-to-left. Note the SHAPE of that
 * failure before proposing a wholesale swap to `getTextInfo()`: it is a wrong
 * answer returned silently, not a throw, so the swap would flip
 * Urdu-in-Nastaliq to left-to-right with no gate anywhere going red.
 */
const RTL_SCRIPTS = new Set([
  'Adlm',
  'Arab',
  'Aran',
  'Hebr',
  'Mand',
  'Mend',
  'Nkoo',
  'Rohg',
  'Samr',
  'Syrc',
  'Thaa',
  'Yezi',
]);

/**
 * The writing direction for a BCP 47 locale tag.
 *
 * A tag carrying its own script subtag wins over the language's usual one:
 * `ar-Latn` is romanized Arabic and reads left-to-right.
 *
 * An unparseable tag yields `'ltr'` rather than throwing. This runs while
 * rendering the document root, and a build that dies on a malformed locale is a
 * worse failure than a page laid out in the wrong direction — the malformed tag
 * is caught by the manifest, not here.
 */
export function textDirection(locale: string): TextDirection {
  const script = localeScript(locale);
  return script !== undefined && RTL_SCRIPTS.has(script) ? 'rtl' : 'ltr';
}

/**
 * The ISO 15924 script a BCP 47 locale tag writes in, or `undefined` when the
 * tag does not parse or CLDR knows no script for it.
 *
 * A registry code (`ar`, `zh-Hant`) answers from the registry's `script`, the
 * one the product's catalogs are written in. Any other tag — a regional variant
 * (`ar-EG`), an explicit script subtag (`ur-Aran`, `ar-Latn`) or a language the
 * registry does not list (`rhg`) — answers from CLDR's likely subtags, which keep
 * a tag's own script subtag.
 */
export function localeScript(locale: string): string | undefined {
  return getLanguage(locale)?.script ?? maximizeLocale(locale)?.script;
}

/**
 * The `og:locale` value for a BCP 47 locale tag.
 *
 * Open Graph wants `language_TERRITORY` (`en_US`), which is not a BCP 47 tag
 * and cannot be produced by string-munging one: `en` carries no territory at
 * all. `maximizeLocale` supplies the territory CLDR considers most likely, which is
 * exactly the guess `en_US` was hardcoding — only now it tracks the locale the
 * page is actually in.
 *
 * Falls back to the tag's language subtag when no region can be resolved, and
 * to the tag as given when it does not parse.
 */
export function openGraphLocale(locale: string): string {
  const maximized = maximizeLocale(locale);
  if (maximized === undefined) {
    return locale;
  }
  return maximized.region === undefined
    ? maximized.language
    : `${maximized.language}_${maximized.region}`;
}
