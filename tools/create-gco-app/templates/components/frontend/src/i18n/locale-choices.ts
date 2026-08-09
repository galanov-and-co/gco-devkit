/**
 * The locales a reader may choose between, and the name each one is offered
 * under.
 *
 * Takes its locales as an ARGUMENT, for the reason `./locale-path.ts` states:
 * the project's declaration lives in a scaffolder-rendered module, and a module
 * that imports it can only be tested inside a generated project. Passing them in
 * also lets a case name the locales it is about — which matters here, because
 * `LOCALES` may or may not carry a pseudo-locale depending on what the project
 * declared, and the exclusion below must be provable either way.
 */

/** One entry in a language switcher. */
export interface LocaleChoice {
  /** The BCP 47 tag, as declared. */
  readonly tag: string;
  /** The language's name IN that language. */
  readonly label: string;
}

/**
 * Region subtags ISO 3166-1 reserves for private use, which is where every
 * pseudo-locale lives: `AA`, `QM`–`QZ`, `XA`–`XZ`, `ZZ`.
 *
 * Matching the RANGE rather than the two tags CLDR happens to ship (`en-XA`
 * accented, `ar-XB` bidi) is the difference between a rule and a denylist. A
 * project that generates its own `de-XA` gets the same treatment without an
 * edit here, and no real market can ever fall into it — the range exists
 * precisely because ISO will never assign from it.
 */
const PRIVATE_USE_REGION = /^(?:AA|Q[M-Z]|X[A-Z]|ZZ)$/;

/**
 * True for a pseudo-locale — a mechanically generated catalog used to find
 * untranslated strings and clipped layouts, never a language anyone reads.
 *
 * `portfolio/rules/i18n.md` §3 bars it from a language switcher outright. §1 PERMITS
 * one in `i18n.locales` — bounded: at most one, region `XA`, `en` default,
 * listed after the default — so on a declaring project this filter removes
 * exactly that tag, and on a project that declares none it removes nothing. It
 * also guards the case where a pseudo-locale reaches the switcher through some
 * OTHER list: the Astro `i18n.locales` block, or a compiled Paraglide runtime,
 * both of which carry the full declared set.
 *
 * A tag that does not parse is not a pseudo-locale: it is a malformed tag, and
 * the manifest is what rejects those.
 */
export function isPseudoLocale(tag: string): boolean {
  let region: string | undefined;
  try {
    region = new Intl.Locale(tag).region;
  } catch {
    return false;
  }
  return region !== undefined && PRIVATE_USE_REGION.test(region);
}

/**
 * The name to offer a locale under: its ENDONYM — the language's own name for
 * itself, `Deutsch` rather than `German`.
 *
 * That is not a stylistic preference. A reader who cannot read the current page
 * is the one using this control, so the one string that must not be in the
 * current language is the name of the language they are looking for.
 *
 * Resolved through CLDR rather than a hand-written map, and so never through
 * the message catalog: a language name is data, not copy, and a catalog entry
 * for it would need re-translating in every locale for every locale added.
 *
 * `fallback: 'none'` makes an unknown-but-well-formed tag return `undefined`
 * instead of echoing the tag back, so the fallback to the tag is this module's
 * decision rather than ICU's — and a malformed tag throws, which is the same
 * outcome by a different route.
 */
export function localeLabel(tag: string): string {
  let label: string | undefined;
  try {
    label = new Intl.DisplayNames([tag], { type: 'language', fallback: 'none' }).of(tag);
  } catch {
    return tag;
  }
  return label ?? tag;
}

/** Every locale a reader may switch to, in declaration order, named in itself. */
export function localeChoices(locales: readonly string[]): LocaleChoice[] {
  return locales
    .filter((tag) => !isPseudoLocale(tag))
    .map((tag) => ({ tag, label: localeLabel(tag) }));
}
