import { toLocaleTag } from '@galanov-and-co/i18n';
import type { T } from '@galanov-and-co/i18n';
// @ts-expect-error — `cloudflare:workers` resolves only under the Cloudflare adapter (run `pnpm mode:ssr`)
import { env } from 'cloudflare:workers';

// Written by `gco-i18n sync`: `catalogFor`, with the FormatJS classes only when a language shipped here needs them.
import { catalogFor } from '../catalog.ts';
import { USER_FACING_LOCALES } from '../locales.ts';
import { servedUnder } from './serving-base.ts';
import { TIME_ZONE } from './time-zone.ts';

/**
 * The languages this mode renders pages in. `gco-i18n sync`'s `public/.assetsignore` keeps the pseudo-locales'
 * catalogs out of every upload, so SSR mode serves the user-facing languages only (decisions.md PD-106).
 */
export const SERVED_LOCALES: readonly string[] = USER_FACING_LOCALES;

/** The `ASSETS` binding at this frontend's serving base, where its `/_i18n/` files are served, on localhost. */
// eslint-disable-next-line @typescript-eslint/no-unsafe-argument -- `env` is the adapter's untyped binding map
const assets = servedUnder(env, import.meta.env.BASE_URL);

/**
 * How `catalogFor` reads: under `astro dev` (`import.meta.env.DEV`), date options outside the kept sets throw
 * in every language; a build prints a kept set in their place in an add-on language. A production build started
 * under Vitest reads `DEV` from Vitest's environment (`"1"`), so it compiles with refusal on. The mode stays
 * `production`, which also refuses pseudo-locales, never served here. Not passed as a literal:
 * `@galanov-and-co/i18n` below 3.2.0 has no `refuseUnkeptDates`, and ignores it.
 */
const OPTIONS = {
  mode: 'production',
  refuseUnkeptDates: import.meta.env.DEV,
  timeZone: TIME_ZONE,
} as const;

/**
 * A language's `t`, per request in workerd: the compiled catalog and the format data workerd lacks, read
 * through the `ASSETS` binding and cached per isolate. A missing file throws `CatalogNotFoundError`, never
 * English.
 */
export function serverT(locale: string): Promise<T> {
  return catalogFor(assets, toLocaleTag(locale), OPTIONS);
}
