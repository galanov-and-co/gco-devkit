/**
 * The sitemap's hreflang alternates, checked both ways (gco-devkit#233). The head carries no hreflang; the
 * sitemap is where every indexed page names its languages (`astro.config.ts`).
 */

export interface SitemapEntry {
  loc: string;
  /** hreflang → href, `x-default` included. */
  links: Map<string, string>;
}

const URL_BLOCK = /<url>([\s\S]*?)<\/url>/g;
const LOC = /<loc>([^<]*)<\/loc>/;
const LINK = /<xhtml:link\b[^>]*\bhreflang="([^"]*)"[^>]*\bhref="([^"]*)"[^>]*\/>/g;

const unescape = (s: string): string =>
  s
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"');

/** The `<url>` entries of one sitemap file. */
export function parseSitemap(xml: string): SitemapEntry[] {
  return [...xml.matchAll(URL_BLOCK)].map(([, body = '']) => ({
    loc: unescape(LOC.exec(body)?.[1] ?? ''),
    links: new Map(
      [...body.matchAll(LINK)].map(([, lang = '', href = '']) => [lang, unescape(href)]),
    ),
  }));
}

/** The `<loc>`s of a sitemap index. */
export function parseSitemapIndex(xml: string): string[] {
  return [...xml.matchAll(/<loc>([^<]*)<\/loc>/g)].map(([, loc = '']) => unescape(loc));
}

export interface SitemapExpectations {
  /** The languages whose pages may be listed. */
  indexed: readonly string[];
  /** The language `x-default` names. */
  defaultLocale: string;
  /** The language of a listed URL, or `undefined` when it has none. */
  languageOf: (url: string) => string | undefined;
}

/**
 * Every problem of the listed entries:
 *
 * - a URL whose language is not indexed (a pseudo-locale included);
 * - an entry whose alternates do not name itself, or that has alternates and no `x-default`, or whose
 *   `x-default` is not its default-language alternate;
 * - an alternate that is not itself listed, or whose own alternates differ: each set must be reciprocal.
 */
export function validateSitemapAlternates(
  entries: readonly SitemapEntry[],
  expected: SitemapExpectations,
): string[] {
  const issues: string[] = [];
  const byLoc = new Map(entries.map((entry) => [entry.loc, entry]));
  const same = (a: Map<string, string>, b: Map<string, string>): boolean =>
    a.size === b.size && [...a].every(([lang, href]) => b.get(lang) === href);

  for (const entry of entries) {
    const language = expected.languageOf(entry.loc);
    if (language === undefined || !expected.indexed.includes(language)) {
      issues.push(`${entry.loc}: listed, but its language ${language ?? '(none)'} is not indexed`);
      continue;
    }
    if (entry.links.size === 0) continue;

    if (entry.links.get(language) !== entry.loc) {
      issues.push(`${entry.loc}: its alternates do not name itself under ${language}`);
    }
    const xDefault = entry.links.get('x-default');
    const defaultHref = entry.links.get(expected.defaultLocale);
    if (xDefault === undefined) issues.push(`${entry.loc}: no x-default alternate`);
    else if (xDefault !== defaultHref) {
      issues.push(
        `${entry.loc}: x-default is ${xDefault}, not the ${expected.defaultLocale} page ${defaultHref ?? '(none)'}`,
      );
    }

    for (const [lang, href] of entry.links) {
      if (lang === 'x-default') continue;
      const other = byLoc.get(href);
      if (other === undefined) issues.push(`${entry.loc}: alternate ${lang} ${href} is not listed`);
      else if (!same(entry.links, other.links)) {
        issues.push(
          `${entry.loc}: alternate ${lang} ${href} does not list the same alternates back`,
        );
      }
    }
  }
  return issues;
}
