import type { T } from '@galanov-and-co/i18n';
import type { CatalogForOptions } from '@galanov-and-co/i18n/workers';
import type { Context } from 'hono';

import type { AppBindings, Env } from '../env.js';
// Written by `gco-i18n sync`: `catalogFor` with the FormatJS classes only when a language this Worker ships needs them.
import { catalogFor } from './catalog.js';
import { negotiate } from './negotiate.js';

/**
 * The options `catalogFor` reads with in this environment: its mode, and whether date options outside the kept sets
 * throw in every language (`I18N_REFUSE_UNKEPT_DATES`, which `makeTestEnv` sets; unset, outside `production`).
 */
export function catalogOptions(
  env: Pick<Env, 'I18N_MODE' | 'I18N_REFUSE_UNKEPT_DATES'>,
): CatalogForOptions {
  return { mode: env.I18N_MODE, refuseUnkeptDates: env.I18N_REFUSE_UNKEPT_DATES };
}

/**
 * This request's `t`: the language negotiated from the stored choice (the `locale` cookie) and `Accept-Language`, its
 * compiled catalog and format data read through `ASSETS` by `catalogFor` with `catalogOptions`, in the environment's
 * mode (wrangler.toml `I18N_MODE`). The response names the language it is in and varies by the headers it was chosen
 * from.
 */
export async function requestT(c: Context<AppBindings>): Promise<T> {
  const locale = negotiate(
    c.req.header('Accept-Language'),
    c.env.I18N_MODE,
    c.req.header('Cookie'),
  );
  const t = await catalogFor(c.env, locale, catalogOptions(c.env));
  c.header('Content-Language', locale);
  c.header('Vary', 'Accept-Language, Cookie', { append: true });
  return t;
}

/**
 * One `Vary` value naming every header the given values name, each once (compared without case, the first spelling
 * kept) and in order; `*` when any value is `*`. A response built from another keeps the negotiated `Accept-Language,
 * Cookie` this way, whatever the other varied on.
 */
export function mergeVary(...values: (string | null | undefined)[]): string {
  const names = new Map<string, string>();
  for (const value of values) {
    for (const raw of (value ?? '').split(',')) {
      const name = raw.trim();
      if (name === '*') return '*';
      if (name !== '' && !names.has(name.toLowerCase())) names.set(name.toLowerCase(), name);
    }
  }
  return [...names.values()].join(', ');
}
