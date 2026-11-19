/**
 * Each shipped language's name in a page's language, for a list of languages (a picker's rows), decided at build time
 * name by name on the Node that runs the build, so nothing is recorded and nothing can drift.
 *
 * A page language P names a target L from CLDR only when `Intl.DisplayNames(P)` resolves to P itself (language and
 * script, region ignored) and `.of(L)` returns a value with `fallback: 'none'`. A locale without data resolves to the
 * host default, and would otherwise return English names labelled as P's. Every other name is L's English name, and L
 * joins the page's fallback list, which a picker marks `lang="en"` (`portfolio/rules/i18n.md` §1).
 *
 * The English name is the registry's `name`; a pseudo-locale, which the registry does not name, takes CLDR's English
 * name. A pseudo-locale page gets the English names pseudo-localized, so its pseudo sweep finds no unlocalized text,
 * and lists no fallback.
 *
 * `kmr` is read through CLDR's `ku`, which is Kurmanji, on both sides: `Intl` canonicalizes `kmr` to `ku` by CLDR's
 * alias (the registry reverses that alias for its own code), so a `kmr` page resolves to `ku` and `.of('kmr')` is
 * `.of('ku')`. The unit test pins both readings.
 */
import { LANGUAGES, getPseudoLocale } from '../registry/languages.js';
import { I18nError } from '../shared/errors.js';
import { pseudoLocalize } from './pseudo.js';
import type { PseudoTag } from './pseudo.js';

export interface LanguageNames {
  /** Each shipped tag's name in the page's language, in shipped order. */
  readonly names: Readonly<Record<string, string>>;
  /** The shipped tags whose name is the English one, in shipped order. */
  readonly fallback: readonly string[];
}

const REGISTRY_NAMES = new Map(LANGUAGES.map((language) => [language.code, language.name]));

/** `tag`'s English name: the registry's, or CLDR's English for a pseudo-locale. Throws for any other tag. */
function englishName(tag: string): string {
  const name = REGISTRY_NAMES.get(tag);
  if (name !== undefined) return name;
  if (getPseudoLocale(tag)?.code === tag) {
    return new Intl.DisplayNames('en', { type: 'language', fallback: 'code' }).of(tag) ?? tag;
  }
  throw new I18nError(`"${tag}" is neither a registry language nor a pseudo-locale, spelt as the registry spells it`);
}

/** Language and script of a locale, maximized: the region is ignored. */
function languageAndScript(tag: string): string {
  const { language, script } = new Intl.Locale(tag).maximize();
  return `${language}-${script ?? ''}`;
}

/** P's CLDR display names, or `undefined` when this runtime has none for P's own language and script. */
function cldrNames(page: string): Intl.DisplayNames | undefined {
  const names = new Intl.DisplayNames(page, { type: 'language', fallback: 'none' });
  return languageAndScript(names.resolvedOptions().locale) === languageAndScript(page) ? names : undefined;
}

/**
 * Every shipped language's name in `page`'s language, from CLDR, with the English name where CLDR has none in it,
 * and the list of those English fallbacks.
 *
 * @param page - the page's language: a registry code or a pseudo-locale.
 * @param shipped - the tags the component ships, pseudo-locales included outside production.
 */
export function languageNames(page: string, shipped: readonly string[]): LanguageNames {
  const english = new Map(shipped.map((tag) => [tag, englishName(tag)]));
  englishName(page); // refuses a page outside the registry
  const pseudo = getPseudoLocale(page)?.code === page ? (page as PseudoTag) : undefined;
  const cldr = pseudo === undefined ? cldrNames(page) : undefined;
  const names: Record<string, string> = {};
  const fallback: string[] = [];
  for (const [tag, englishTag] of english) {
    if (pseudo !== undefined) {
      names[tag] = pseudoLocalize(englishTag, pseudo);
      continue;
    }
    const name = cldr?.of(tag);
    if (name === undefined) fallback.push(tag);
    names[tag] = name ?? englishTag;
  }
  return { names, fallback };
}
