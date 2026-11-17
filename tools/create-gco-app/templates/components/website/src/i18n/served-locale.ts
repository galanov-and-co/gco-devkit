import type { Locale } from './locales.ts';
import { SERVED_LOCALES } from './server-t.ts';

/**
 * The language a `[locale]` route parameter names, or `undefined` when this build does not serve it: the page
 * answers 404. A static build serves every language it builds; an SSR build only the user-facing ones, since
 * `sync`'s `.assetsignore` keeps the pseudo-locale catalogs out of the assets.
 */
export function servedLocale(param: string | undefined): Locale | undefined {
  return SERVED_LOCALES.includes(param ?? '') ? (param as Locale) : undefined;
}

/** The `getStaticPaths` of a `[locale]` page: one path per served language. */
export function localePaths(): { params: { locale: string } }[] {
  return SERVED_LOCALES.map((locale) => ({ params: { locale } }));
}
