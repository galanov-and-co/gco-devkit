/**
 * Locale-segment arithmetic on paths.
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
 * Every page path carries its language (`prefixDefaultLocale: true`). A caller
 * that keys on the route rather than the language — `BaseLayout.astro`'s
 * indexing decision — takes it back off.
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
