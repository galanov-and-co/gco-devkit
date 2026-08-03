/**
 * Paraglide `urlPatterns`, built from the Astro `base`.
 *
 * ## Why this file exists
 *
 * Paraglide's `url` strategy reads the locale out of the request path with
 * URLPattern. Its DEFAULT pattern assumes the locale is the FIRST path segment,
 * which is true only when the site is served from the domain root. A project's
 * second frontend is served under `/<name>/`, so the first segment is the base
 * and the locale is the second — and the failure is SILENT:
 *
 *   - the build stays green,
 *   - the server-rendered shell is correct (the middleware sets the locale from
 *     Astro's own routing, which does understand `base`),
 *   - every island hydrates to `baseLocale` because the client re-resolves from
 *     the URL and matches nothing,
 *   - React logs a #418 hydration mismatch, and `localizeHref()` emits base-less
 *     links that 404.
 *
 * Nothing in a build log says any of that. The post-hydration island-locale
 * assertion in the E2E suite is what catches it, and it only catches it on a
 * project with two or more frontends — with a root base the bug is structurally
 * unreproducible.
 *
 * ## The syntax
 *
 * URLPattern optional-group syntax `{<prefix>/}?` matches the path both with and
 * without the prefix, which is what keeps one pattern list correct for a project
 * whose frontend later gains a sibling and moves off the root base.
 *
 * The base prefix is interpolated by the SCAFFOLDER from the same value it
 * writes into `base` and `outDir` in `astro.config.ts` — Astro exposes no
 * build-time hook that could keep a hand-written pattern in sync with `base`, so
 * the three are derived together at render time and held in lockstep by
 * `frontend-base.test.ts` in the scaffolder.
 */

/** One Paraglide URL pattern: a canonical shape plus its per-locale forms. */
export interface LocaleUrlPattern {
  pattern: string;
  localized: [string, string][];
}

export interface LocaleUrlPatternOptions {
  /**
   * The Astro `base` as a bare path prefix WITH a trailing slash and NO leading
   * slash — `''` when the frontend owns the domain root, `'main/'` when it is
   * served at `/main`.
   */
  basePrefix: string;
  /** Every declared locale. Order is irrelevant; matching is by segment. */
  locales: readonly string[];
}

/**
 * Build the `urlPatterns` list for `paraglideVitePlugin`.
 *
 * @throws Error when `basePrefix` is given in a shape that would silently
 *   produce a pattern matching nothing — a leading slash or a missing trailing
 *   one. Both look plausible and neither fails loudly downstream.
 */
export function localeUrlPatterns({
  basePrefix,
  locales,
}: LocaleUrlPatternOptions): LocaleUrlPattern[] {
  if (basePrefix.startsWith('/')) {
    throw new Error(
      `localeUrlPatterns: basePrefix must not start with "/" (got "${basePrefix}"). ` +
        'Pass the bare prefix, e.g. "main/" for an Astro base of "/main".',
    );
  }
  if (basePrefix !== '' && !basePrefix.endsWith('/')) {
    throw new Error(
      `localeUrlPatterns: a non-empty basePrefix must end with "/" (got "${basePrefix}"). ` +
        'Without it the optional group swallows the separator and the locale segment never matches.',
    );
  }

  // `{main/}?` — optional, so the same list matches a root-served build too.
  const group = basePrefix === '' ? '' : `{${basePrefix}}?`;

  return [
    {
      pattern: `/${group}:path(.*)?`,
      localized: locales.map((locale) => [locale, `/${group}${locale}/:path(.*)?`]),
    },
  ];
}
