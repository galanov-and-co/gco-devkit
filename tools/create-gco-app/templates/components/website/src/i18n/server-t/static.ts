import { createT, formattersFor, toLocaleTag } from '@galanov-and-co/i18n';
import type { CompiledCatalog, T } from '@galanov-and-co/i18n';
import { loadFormatData } from '@galanov-and-co/i18n/build';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

import { LOCALES } from '../locales.ts';
import type { ServerOffer } from '../offer.ts';
import { TIME_ZONE } from './time-zone.ts';

/** The languages this mode renders pages in: every shipped one, pseudo-locales included (static mode). */
export const SERVED_LOCALES: readonly string[] = LOCALES;

const cache = new Map<string, Promise<T>>();

/**
 * A language's `t`, at build: the catalog `gco-i18n sync` compiled into `public/_i18n/`, with the format data
 * Node lacks for the language loaded first. Never imports `cloudflare:workers`, which loads only in workerd.
 */
export function serverT(locale: string): Promise<T> {
  let t = cache.get(locale);
  if (t === undefined) {
    t = load(locale);
    cache.set(locale, t);
  }
  return t;
}

async function load(locale: string): Promise<T> {
  const tag = toLocaleTag(locale);
  const file = path.resolve(process.cwd(), 'public/_i18n', `${tag}.json`);
  const catalog = JSON.parse(await readFile(file, 'utf8')) as CompiledCatalog;
  await loadFormatData(tag);
  return createT(catalog, { locale: tag, formatters: formattersFor(tag), timeZone: TIME_ZONE });
}

/**
 * The page's suggestion line: a static page is built before any request, so the browser decides it. It takes what SSR
 * mode's `serverOffer` takes, so `LanguageOffer.astro` calls either.
 */
export const serverOffer: (request: Request, locale: string) => Promise<ServerOffer> = () =>
  Promise.resolve('browser');
