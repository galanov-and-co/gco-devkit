/**
 * Takes the language out of a page's address, so a check can print a mistake that every language's page repeats once.
 *
 * The languages and the website's own root are arguments, as in `src/i18n/locale-path.ts`: the modules that hold them
 * are generated.
 */

/** What tells a language segment from the rest of an address. */
export interface SiteLanguages {
  /** The website's own root: `/`, or `/<name>/` when it shares its host (`COMPONENT_ROOT`). */
  readonly root: string;
  readonly locales: readonly string[];
}

const LANGUAGE = '<language>';

/** The language of the page at `address`, if it has one, and the address every language's copy of it shares. */
export function splitLanguage(
  address: string,
  { root, locales }: SiteLanguages,
): { language?: string; page: string } {
  if (!address.startsWith(root)) return { page: address };
  const [first = '', ...rest] = address.slice(root.length).split('/');
  if (!locales.includes(first)) return { page: address };
  return { language: first, page: `${root}${LANGUAGE}/${rest.join('/')}` };
}

const URL_IN_TEXT = /(https?:\/\/[^\s/:]+(?::\d+)?)(\/[^\s:]*)/g;

/** `message` with the language taken out of each URL in it. */
export function withoutLanguage(message: string, languages: SiteLanguages): string {
  return message.replace(
    URL_IN_TEXT,
    (_url, origin: string, address: string) => origin + splitLanguage(address, languages).page,
  );
}

/** `78 languages, for example /de/about/`, or the address alone when there is one language or none. */
export function describePages(languages: ReadonlySet<string>, example: string): string {
  return languages.size > 1 ? `${languages.size} languages, for example ${example}` : example;
}
