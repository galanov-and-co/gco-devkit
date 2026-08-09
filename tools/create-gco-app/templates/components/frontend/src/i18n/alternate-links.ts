import { openGraphLocale } from './document-locale.ts';

/** Inputs shared by document-head and Open Graph alternate metadata. */
export interface AlternateLinksOptions {
  /**
   * The locales to emit alternates for, in the spelling used in URL segments.
   *
   * This is a USER-FACING list: `hreflang` and the Open Graph locale alternates
   * are crawler-facing, so a pseudo-locale must never appear among them
   * (`portfolio/rules/i18n.md` §1, §3). Pass the narrowed list, not every declared
   * locale — and note that the caller's OTHER locale argument, the one handed to
   * `stripLocalePrefix`, must stay FULL, or the pseudo route's own prefix is not
   * recognised and every alternate on that page is emitted double-prefixed,
   * silently.
   */
  locales: readonly string[];
  /** The locale represented by the page currently being rendered. */
  activeLocale: string;
  /** The locale that `x-default` must name. */
  defaultLocale: string;
  /** Serving prefix without a leading slash, with a trailing slash when nonempty. */
  basePrefix: string;
  /** The page path after its locale segment has been removed. */
  path: string;
  /** Absolute site origin used to make crawler-facing URLs absolute. */
  site: string | URL;
}

/** The two alternate representations rendered by `astro-seo`. */
export interface AlternateLinks {
  languageAlternates: { hrefLang: string; href: string }[];
  localeAlternate: string[];
}

/**
 * Derive every alternate URL from the locale-stripped path once.
 *
 * `x-default` deliberately names the default locale page instead of the site
 * root: the root is a redirect/negotiation entrypoint, never the canonical
 * content URL crawlers should use as their fallback.
 */
export function alternateLinks({
  locales,
  activeLocale,
  defaultLocale,
  basePrefix,
  path,
  site,
}: AlternateLinksOptions): AlternateLinks {
  const hrefFor = (locale: string): string =>
    new URL(`/${basePrefix}${locale}/${path.replace(/^\//, '')}`, site).href;

  const languageAlternates = locales.map((locale) => ({
    hrefLang: locale,
    href: hrefFor(locale),
  }));

  languageAlternates.push({ hrefLang: 'x-default', href: hrefFor(defaultLocale) });

  return {
    languageAlternates,
    localeAlternate: locales
      .filter((locale) => locale !== activeLocale)
      .map((locale) => openGraphLocale(locale)),
  };
}
