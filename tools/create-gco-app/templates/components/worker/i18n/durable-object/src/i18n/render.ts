import { toLocaleTag } from '@galanov-and-co/i18n';
import type { T } from '@galanov-and-co/i18n';

import type { Env } from '../env.js';
// Written by `gco-i18n sync`: `catalogFor`, re-exported from `@galanov-and-co/i18n/workers`.
import { catalogFor } from './catalog.js';
// Written by `gco-i18n sync`: the languages this host ships to people.
import { DEFAULT_LOCALE, USER_FACING_LOCALES } from './locales.js';

/** What a renderer reads from a host's `env`: the i18n vars, and `ASSETS`, which a Durable Object's `env` carries. */
export type RenderEnv = Pick<Env, 'I18N_MODE' | 'I18N_REFUSE_UNKEPT_DATES'> & { ASSETS: Fetcher };

/**
 * The language a message for `locale` is rendered in: `locale` when the host ships it to people, else the default.
 * A host has no request to negotiate from, so its caller names the language; a pseudo-locale is never shipped to
 * people, and `catalogFor` refuses one in production, so it falls back too.
 */
export function renderLocale(locale: string): string {
  return (USER_FACING_LOCALES as readonly string[]).includes(locale) ? locale : DEFAULT_LOCALE;
}

/**
 * The `t` of `locale` (`renderLocale`): its compiled catalog and format data read through `ASSETS` by `catalogFor`,
 * in the environment's mode (wrangler.toml `I18N_MODE`), with date options outside the kept sets refused where
 * `I18N_REFUSE_UNKEPT_DATES` asks (`makeTestEnv` sets it).
 */
export async function translatorFor(env: RenderEnv, locale: string): Promise<T> {
  return catalogFor(env, toLocaleTag(renderLocale(locale)), {
    mode: env.I18N_MODE,
    refuseUnkeptDates: env.I18N_REFUSE_UNKEPT_DATES,
  });
}
