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
