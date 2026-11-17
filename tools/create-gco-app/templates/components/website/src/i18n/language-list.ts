import { getLanguage } from '@galanov-and-co/i18n/registry';

export interface LanguageEntry {
  /** The language's tag, which its page path carries. */
  readonly tag: string;
  /** The language's name in itself, from the registry. */
  readonly name: string;
  /** Its writing direction, for the entry's own `dir`. */
  readonly dir: 'ltr' | 'rtl';
}

/**
 * The `/languages/` page's entries: each language named in itself, with its own direction, so each entry
 * carries the `lang` and `dir` of its language rather than the page's (Han glyphs follow `lang`). Pass the
 * user-facing languages: a pseudo-locale is never listed.
 */
export function languageEntries(tags: readonly string[]): LanguageEntry[] {
  return tags.map((tag) => {
    const language = getLanguage(tag);
    if (language === undefined) throw new Error(`${tag} is not a registry language`);
    return { tag, name: language.nativeName, dir: language.direction };
  });
}
