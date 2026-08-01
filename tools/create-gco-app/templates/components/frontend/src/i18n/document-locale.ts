/**
 * The two facts the document root has to state about the active locale, derived
 * from the locale tag itself.
 *
 * `core/rules/i18n.md` §5 requires `lang` AND `dir` on the document root, from
 * the active locale. `lang` is the tag, so it needs nothing computed; `dir` and
 * the Open Graph locale do.
 *
 * Both derivations go through `Intl.Locale`, which resolves against CLDR's
 * likely-subtags data, rather than through a hand-maintained language list. The
 * language list would be the thing that rots: `ckb`, `ug`, `yi` and `dv` are all
 * right-to-left and all easy to leave out of one. The SCRIPT list below cannot
 * rot the same way — the set of right-to-left scripts is a property of writing
 * systems, not of which markets a project has entered.
 *
 * `Intl.Locale.prototype.getTextInfo()` would answer the direction question
 * directly and is deliberately not used: it is newer than the baseline these
 * projects target, TypeScript types it only under an `esnext` lib the shared
 * tsconfig does not enable, and its absence in a runtime is not a throw — a
 * missing method reached through a cast is a `TypeError` at render time, in
 * production, on the one locale nobody tested. `maximize()` is ES2020 and is
 * present everywhere this code runs.
 *
 * Takes its locale as an ARGUMENT for the same reason `./locale-path.ts` does:
 * the project's declared locales live in a scaffolder-rendered module, and a
 * module that imports it can only be tested inside a generated project. Callers
 * pass the active locale — `BaseLayout.astro` passes Paraglide's `getLocale()`,
 * which is the locale the page's MESSAGES resolved in, so `lang` cannot claim a
 * language the copy is not written in.
 */

/** The writing direction of a document. */
export type TextDirection = 'ltr' | 'rtl';

/**
 * Unicode script codes written right-to-left.
 *
 * Every script `Intl.Locale#maximize()` can produce for a right-to-left
 * language. `Aran` (Nastaliq) is a style of `Arab` and is listed because CLDR
 * emits it for `ur` in some data versions.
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
  let script: string | undefined;
  try {
    script = new Intl.Locale(locale).maximize().script;
  } catch {
    return 'ltr';
  }
  return script !== undefined && RTL_SCRIPTS.has(script) ? 'rtl' : 'ltr';
}

/**
 * The `og:locale` value for a BCP 47 locale tag.
 *
 * Open Graph wants `language_TERRITORY` (`en_US`), which is not a BCP 47 tag
 * and cannot be produced by string-munging one: `en` carries no territory at
 * all. `maximize()` supplies the territory CLDR considers most likely, which is
 * exactly the guess `en_US` was hardcoding — only now it tracks the locale the
 * page is actually in.
 *
 * Falls back to the tag's language subtag when no region can be resolved, and
 * to the tag as given when it does not parse.
 */
export function openGraphLocale(locale: string): string {
  let maximized: Intl.Locale;
  try {
    maximized = new Intl.Locale(locale).maximize();
  } catch {
    return locale;
  }
  return maximized.region === undefined
    ? maximized.language
    : `${maximized.language}_${maximized.region}`;
}
