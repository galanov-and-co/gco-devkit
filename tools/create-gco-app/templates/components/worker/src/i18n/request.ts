import type { T } from '@galanov-and-co/i18n';
import type { Context } from 'hono';

import type { AppBindings } from '../env.js';
// Written by `gco-i18n sync`: `catalogFor` with the FormatJS classes only when a language this Worker ships needs them.
import { catalogFor } from './catalog.js';
import { negotiate } from './negotiate.js';

/**
 * This request's `t`: the language negotiated from `Accept-Language`, its compiled catalog and format data read
 * through `ASSETS` by `catalogFor`, in the environment's mode (wrangler.toml `I18N_MODE`). The response names the
 * language it is in and varies by the header it was chosen from.
 */
export async function requestT(c: Context<AppBindings>): Promise<T> {
  const mode = c.env.I18N_MODE;
  const locale = negotiate(c.req.header('Accept-Language'), mode);
  const t = await catalogFor(c.env, locale, { mode });
  c.header('Content-Language', locale);
  c.header('Vary', 'Accept-Language', { append: true });
  return t;
}
