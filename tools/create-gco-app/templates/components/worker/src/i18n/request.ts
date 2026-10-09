import type { T } from '@galanov-and-co/i18n';
import type { CatalogForOptions } from '@galanov-and-co/i18n/workers';
import type { Context } from 'hono';

import type { AppBindings, Env } from '../env.js';
// Written by `gco-i18n sync`: `catalogFor` with the FormatJS classes only when a language this Worker ships needs them.
import { catalogFor } from './catalog.js';
import { negotiate } from './negotiate.js';

/**
 * The options `catalogFor` reads with in this environment: its mode, and whether an add-on language's date options
 * outside the kept sets throw (`I18N_REFUSE_UNKEPT_DATES`, which `makeTestEnv` sets; unset, outside `production`).
 */
export function catalogOptions(
  env: Pick<Env, 'I18N_MODE' | 'I18N_REFUSE_UNKEPT_DATES'>,
): CatalogForOptions {
  // Not returned as a literal: `@galanov-and-co/i18n` below 3.2.0 has no `refuseUnkeptDates`, and ignores it.
  const options = { mode: env.I18N_MODE, refuseUnkeptDates: env.I18N_REFUSE_UNKEPT_DATES };
  return options;
}

/**
 * This request's `t`: the language negotiated from `Accept-Language`, its compiled catalog and format data read
 * through `ASSETS` by `catalogFor` with `catalogOptions`, in the environment's mode (wrangler.toml `I18N_MODE`). The
 * response names the language it is in and varies by the header it was chosen from.
 */
export async function requestT(c: Context<AppBindings>): Promise<T> {
  const locale = negotiate(c.req.header('Accept-Language'), c.env.I18N_MODE);
  const t = await catalogFor(c.env, locale, catalogOptions(c.env));
  c.header('Content-Language', locale);
  c.header('Vary', 'Accept-Language', { append: true });
  return t;
}
