/**
 * Locale-segment arithmetic on paths and glob keys.
 *
 * Every function here takes its locale list as an ARGUMENT rather than reading
 * the project's. That is not ceremony — the declared locales live in a module
 * the scaffolder renders from `.gco.spec.json`, and a module that imports it
 * can only be tested inside a generated project. Keeping the logic parameterized
 * puts it in devkit's own test run too, and lets each case name the locales it
 * is about instead of inheriting whichever ones this project happens to declare.
 *
 * `src/i18n/locales.ts` holds the project's actual `DEFAULT_LOCALE`/`LOCALES`;
 * callers pair the two.
 */

/** True when `segment` is one of `locales`. */
export function isLocaleSegment(segment: string, locales: readonly string[]): boolean {
  return locales.includes(segment);
}

/**
 * Strip a leading locale segment from a route path.
 *
 * `Astro.url.pathname` and the `import.meta.glob` keys under `src/pages/` both
 * carry the locale prefix once `prefixDefaultLocale: true` is on. Callers that
 * key on the SOURCE page rather than on the rendered locale — the OG pipeline is
 * the whole of that set today — have to take it back off.
 *
 * Leading and trailing slashes are preserved exactly as given; only the segment
 * goes. A path whose first segment is not a declared locale is returned
 * unchanged, so this is safe to apply unconditionally.
 */
export function stripLocalePrefix(routePath: string, locales: readonly string[]): string {
  const leadingSlash = routePath.startsWith('/');
  const body = leadingSlash ? routePath.slice(1) : routePath;

  const slash = body.indexOf('/');
  const first = slash === -1 ? body : body.slice(0, slash);
  if (!isLocaleSegment(first, locales)) return routePath;

  const rest = slash === -1 ? '' : body.slice(slash + 1);
  return leadingSlash ? `/${rest}` : rest;
}

/**
 * The `src/pages/` prefixes a page may be authored under, most specific first.
 *
 * `''` covers routes that are not localized (native `.md` at the pages root),
 * and the locale prefixes cover the localized pages. The default locale comes
 * first because it is the only locale guaranteed to have source pages — every
 * other locale's routes are produced by Astro's `i18n.fallback` rewrite until
 * someone authors them.
 */
export function pagePrefixes(defaultLocale: string, locales: readonly string[]): string[] {
  return [
    '',
    `${defaultLocale}/`,
    ...locales.filter((locale) => locale !== defaultLocale).map((locale) => `${locale}/`),
  ];
}

/**
 * The bare base prefix — the shape `swapLocaleInPath` and `localeUrlPatterns`
 * both take — from Vite's `import.meta.env.BASE_URL`.
 *
 * Three spellings mean the same location and Astro produces all of them
 * depending on `base` and `trailingSlash`: `/`, `/main`, `/main/`. This
 * normalizes to `''` and `'main/'`.
 *
 * Takes the URL as an argument rather than reading `import.meta.env` itself, so
 * it is a plain function with a test rather than a module whose behaviour
 * depends on which bundler imported it.
 */
export function basePrefixFromBaseUrl(baseUrl: string): string {
  const bare = baseUrl.replace(/^\//, '').replace(/\/$/, '');
  return bare === '' ? '' : `${bare}/`;
}

/**
 * Derive the serving prefix from a localized runtime pathname.
 *
 * During Astro 7.1.3 prerendering `import.meta.env.BASE_URL` can be `/` inside
 * an Astro layout even when the configured base is `/main`; `Astro.url.pathname`
 * still carries `/main/en/`. The locale segment is therefore the stable
 * boundary: everything before it is the base, and everything after it is the
 * page route. `undefined` means the pathname is not localized and lets utility
 * callers fall back to their existing base source.
 */
export function basePrefixFromLocalizedPath(
  pathname: string,
  originPathname: string,
  locales: readonly string[],
): string | undefined {
  const segments = pathname.replace(/^\//, '').split('/').filter(Boolean);
  const originSegments = originPathname.replace(/^\//, '').split('/').filter(Boolean);
  if (originSegments.length === 0 || !isLocaleSegment(originSegments[0]!, locales)) {
    return undefined;
  }

  // Match the page-route suffix, not merely the first locale-looking segment.
  // A component may itself be named `en`: `/en/de/about/` then has two locale
  // candidates, but only `de` is followed by the origin route's `about/` tail.
  // This also survives Astro fallback rewrites, where `pathname` can carry the
  // default locale while `originPathname` carries the requested locale.
  const routeSegments = originSegments.slice(1);
  const localeIndex = segments.findIndex(
    (segment, index) =>
      isLocaleSegment(segment, locales) &&
      segments.slice(index + 1).join('/') === routeSegments.join('/'),
  );
  if (localeIndex === -1) return undefined;
  if (localeIndex === 0) return '';
  return `${segments.slice(0, localeIndex).join('/')}/`;
}

export interface LocaleSwapOptions {
  /**
   * The URL to rewrite, relative to the origin: a pathname, optionally carrying
   * `?query` and `#hash`. `location.pathname + location.search + location.hash`
   * is exactly this shape, and is what the switcher passes.
   */
  path: string;
  /** The locale to switch TO. Must be one of `locales`. */
  locale: string;
  /** Every declared locale — how a segment is recognized as already being one. */
  locales: readonly string[];
  /**
   * The Astro `base` as a bare prefix WITH a trailing slash and NO leading one —
   * `''` at the domain root, `'main/'` under `/main`. Same shape
   * `localeUrlPatterns` takes, from the same rendered value.
   */
  basePrefix: string;
}

/**
 * Rewrite a URL path to the same page in another locale.
 *
 * The switcher's whole job, and the reason it is a function here rather than
 * three lines inside the `.svelte`: the arithmetic has six cases (root, nested,
 * trailing slash or not, query, hash, a path already carrying a different
 * locale) and none of them is visible in a rendered island.
 *
 * Query and hash are carried across verbatim. That is the half a build-time
 * `<a href>` cannot do — the link is fixed when the page is built and the
 * query and fragment only exist at click time.
 *
 * @throws Error when `locale` is not declared, or when `path` does not sit
 *   under `basePrefix`. Both would otherwise produce a URL that looks right and
 *   404s: a locale Astro does not route, or a path with the serving prefix
 *   dropped. The switcher calls this BEFORE `preventDefault()` precisely so a
 *   throw leaves the anchor's own `href` to navigate instead.
 */
export function swapLocaleInPath({ path, locale, locales, basePrefix }: LocaleSwapOptions): string {
  if (!isLocaleSegment(locale, locales)) {
    throw new Error(
      `swapLocaleInPath: "${locale}" is not a declared locale ` +
        `(declared: ${locales.join(', ') || 'none'}).`,
    );
  }

  // Hash first: a fragment may itself contain a `?`, and everything after `#`
  // is opaque to the path.
  const hashAt = path.indexOf('#');
  const hash = hashAt === -1 ? '' : path.slice(hashAt);
  const beforeHash = hashAt === -1 ? path : path.slice(0, hashAt);

  const queryAt = beforeHash.indexOf('?');
  const query = queryAt === -1 ? '' : beforeHash.slice(queryAt);
  const pathname = queryAt === -1 ? beforeHash : beforeHash.slice(0, queryAt);

  const body = pathname.replace(/^\//, '');
  const withinBase = stripBasePrefix(body, basePrefix, path);

  // Safe unconditionally: a path whose first segment is not a declared locale
  // comes back untouched, which is what turns `/main/` into `/main/de/` rather
  // than eating a real page segment.
  const rest = stripLocalePrefix(withinBase, locales);

  return `/${basePrefix}${locale}/${rest}${query}${hash}`;
}

/**
 * The part of `body` below the serving prefix.
 *
 * `/main` and `/main/` are the same location, and Astro serves both, so the
 * bare form is accepted rather than treated as a path outside the base.
 */
function stripBasePrefix(body: string, basePrefix: string, path: string): string {
  if (basePrefix === '') return body;
  if (body === basePrefix.replace(/\/$/, '')) return '';
  if (body.startsWith(basePrefix)) return body.slice(basePrefix.length);

  throw new Error(
    `swapLocaleInPath: "${path}" is not served under base "/${basePrefix}". ` +
      'Pass the bare prefix with a trailing slash and no leading one, e.g. "main/".',
  );
}
