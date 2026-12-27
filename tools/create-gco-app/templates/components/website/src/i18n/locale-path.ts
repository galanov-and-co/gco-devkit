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
