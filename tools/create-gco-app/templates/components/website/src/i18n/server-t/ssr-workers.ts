import { toLocaleTag } from '@galanov-and-co/i18n';
import type { T } from '@galanov-and-co/i18n';
// @ts-expect-error — `cloudflare:workers` resolves only under the Cloudflare adapter (run `pnpm mode:ssr`)
import { env } from 'cloudflare:workers';

// Written by `gco-i18n sync`: `catalogFor`, with the FormatJS classes only when a language shipped here needs them.
import { catalogFor } from '../catalog.ts';
import { USER_FACING_LOCALES } from '../locales.ts';
import { cachedReader, lineFor, offerStrings, type ServerOffer } from '../offer.ts';
import { MATCH_TABLE } from '../picker-table.ts';
import { servedUnder } from './serving-base.ts';
import { TIME_ZONE } from './time-zone.ts';

/**
 * The languages this mode renders pages in. `gco-i18n sync`'s `public/.assetsignore` keeps the pseudo-locales'
 * catalogs out of every upload, so SSR mode serves the user-facing languages only.
 */
export const SERVED_LOCALES: readonly string[] = USER_FACING_LOCALES;

/** The `ASSETS` binding at this website's serving base, where its `/_i18n/` files are served, on localhost. */
// eslint-disable-next-line @typescript-eslint/no-unsafe-argument -- `env` is the adapter's untyped binding map
const assets = servedUnder(env, import.meta.env.BASE_URL);

/**
 * A language's `t`, per request in workerd: the compiled catalog and the format data workerd lacks, read
 * through the `ASSETS` binding and cached per isolate. A missing file throws `CatalogNotFoundError`, never
 * English.
 *
 * How `catalogFor` reads: under `astro dev` (`import.meta.env.DEV`), date options outside the kept sets throw
 * in every language; a build prints a kept set in their place in an add-on language. A production build started
 * under Vitest reads `DEV` from Vitest's environment (`"1"`), so it compiles with refusal on. The mode stays
 * `production`, which also refuses pseudo-locales, never served here.
 */
export function serverT(locale: string): Promise<T> {
  return catalogFor(assets, toLocaleTag(locale), {
    mode: 'production',
    refuseUnkeptDates: import.meta.env.DEV,
    timeZone: TIME_ZONE,
  });
}

/** An offer file, `_i18n/offer/<tag>.json`, read through the `ASSETS` binding and cached per isolate. */
const readOffer = cachedReader(async (tag) => {
  const response = await assets.ASSETS.fetch(
    new Request(`http://localhost/_i18n/offer/${tag}.json`),
  );
  if (!response.ok) {
    console.warn(`suggestion line: _i18n/offer/${tag}.json answered ${String(response.status)}`);
    return undefined;
  }
  return offerStrings(await response.json());
});

/**
 * The page's suggestion line, decided from the request's `Accept-Language` and cookies (`../offer.ts`), with its
 * strings, so the line arrives in the page's HTML.
 */
export function serverOffer(request: Request, locale: string): Promise<ServerOffer> {
  return lineFor(request, locale, { table: MATCH_TABLE, served: SERVED_LOCALES, read: readOffer });
}
