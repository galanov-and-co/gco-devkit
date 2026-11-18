/**
 * What search engines may index, and how the sitemap carries it (`portfolio/rules/frontend/seo.md` §4,
 * `portfolio/rules/i18n.md` §8).
 *
 * Takes the language sets as arguments: the project's own come from `sync`'s `src/i18n/locales.ts`, which a test
 * here would otherwise have to render.
 */

/**
 * The pages that are app screens: routes after the language segment (`account/`, `settings/billing/`). Every
 * app screen carries `noindex` and is left out of the sitemap. A marketing site has none.
 */
export const APP_SCREENS: readonly string[] = [];

/** Whether a page may be indexed: its language is in `index`, and it is not an app screen. */
export function isIndexable(
  locale: string,
  route: string,
  indexed: readonly string[],
  appScreens: readonly string[] = APP_SCREENS,
): boolean {
  return indexed.includes(locale) && !appScreens.includes(route);
}

/**
 * The page a URL addresses: its language segment and the route after it, both read after `basePath` (`/` or
 * `/main/`). `undefined` for a URL outside the base or without a language segment.
 */
export function pageOf(
  url: string,
  basePath: string,
  locales: readonly string[],
): { locale: string; route: string } | undefined {
  const { pathname } = new URL(url);
  if (!pathname.startsWith(basePath)) return undefined;
  const [locale, ...rest] = pathname.slice(basePath.length).split('/');
  if (locale === undefined || !locales.includes(locale)) return undefined;
  return { locale, route: rest.join('/') };
}

/**
 * Most bytes one sitemap file may hold. Workers Static Assets refuses a file over 25 MiB, and a search engine
 * reads at most 50 MB, so a file stays under 20 MiB: `scripts/i18n/assert-build.ts` refuses a larger one.
 */
export const SITEMAP_FILE_BYTES = 20 * 1024 * 1024;

/** The route length `sitemapEntryLimit` budgets for; a longer route only makes a file bigger than planned. */
export const SITEMAP_ROUTE_CHARS = 100;

/**
 * URLs per sitemap file. Each entry repeats one `<xhtml:link>` per indexed language plus `x-default`, so the
 * bytes of a file grow with the square of the language count: with every registry language indexed, some fifty
 * pages in one file pass `SITEMAP_FILE_BYTES` several times over. Capped at 2,000, and lowered until
 * `SITEMAP_FILE_BYTES` holds a file of longest-route entries.
 */
export function sitemapEntryLimit(languageCount: number, siteUrl: string): number {
  const urlChars = siteUrl.length + '/zh-Hant/'.length + SITEMAP_ROUTE_CHARS;
  const linkBytes = '<xhtml:link rel="alternate" hreflang="zh-Hant" href=""/>'.length + urlChars;
  const entryBytes = '<url><loc></loc></url>'.length + urlChars + (languageCount + 1) * linkBytes;
  return Math.max(1, Math.min(2000, Math.floor(SITEMAP_FILE_BYTES / entryBytes)));
}
