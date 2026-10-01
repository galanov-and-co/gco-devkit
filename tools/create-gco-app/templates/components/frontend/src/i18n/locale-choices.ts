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
import { canonicalizeLocaleTag, maximizeLocale } from '@galanov-and-co/i18n';
import { getLanguage } from '@galanov-and-co/i18n/registry';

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

/** A region subtag in a canonical tag: two capitals or three digits, never a variant. */
const REGION_SUBTAG = /^(?:[A-Z]{2}|[0-9]{3})$/;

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
 *
 * The region is the tag's OWN subtag, read from its canonical spelling. CLDR's
 * likely-subtags fill (`maximizeLocale`) would not do: it replaces `ZZ`, the
 * unknown region, with the language's likely one (`es-ZZ` → `es-Latn-ES`).
 */
export function isPseudoLocale(tag: string): boolean {
  const region = canonicalizeLocaleTag(tag)
    ?.split('-')
    .find((subtag) => REGION_SUBTAG.test(subtag));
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
 * Resolved through the language registry's `nativeName` rather than a
 * hand-written map or `Intl.DisplayNames`, and so never through the message
 * catalog: a language name is data, not copy, and a catalog entry for it would
 * need re-translating in every locale for every locale added.
 *
 * The registry lists a language once, not every regional tag a product may
 * declare, so a tag it does not list is looked up again through its likely
 * subtags (`maximizeLocale`), from the most specific spelling to the base
 * language: `zh` → `zh-Hans`, `zh-TW` → `zh-Hant`, `pt-BR` → `pt`,
 * `es-419` → `es`. Only a tag none of those reach is offered under itself.
 *
 * This runs at build: the page passes the result to the switcher island, which
 * bundles neither the registry nor this module (PD-99).
 */
export function localeLabel(tag: string): string {
  for (const candidate of labelCandidates(tag)) {
    const name = getLanguage(candidate)?.nativeName;
    if (name !== undefined) return name;
  }
  return tag;
}

/** The registry codes to try for `tag`, most specific first, without repeats. */
function labelCandidates(tag: string): string[] {
  const likely = maximizeLocale(tag);
  if (likely === undefined) return [tag];
  const { language, script, region } = likely;
  const spellings = [
    tag,
    script !== undefined && region !== undefined ? `${language}-${script}-${region}` : undefined,
    script !== undefined ? `${language}-${script}` : undefined,
    region !== undefined ? `${language}-${region}` : undefined,
    language,
  ];
  return [...new Set(spellings.filter((spelling) => spelling !== undefined))];
}

/** Every locale a reader may switch to, in declaration order, named in itself. */
export function localeChoices(locales: readonly string[]): LocaleChoice[] {
  return locales
    .filter((tag) => !isPseudoLocale(tag))
    .map((tag) => ({ tag, label: localeLabel(tag) }));
}
