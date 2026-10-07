/**
 * The active language's compiled catalog, read through `gco-i18n sync`'s
 * `loadCatalog`: a `switch` of `require`s, so a language's catalog is read when
 * it becomes active, never at startup for every language.
 */
import { CatalogNotFoundError, CatalogTooLargeError, toLocaleTag } from '@galanov-and-co/i18n';
import type { CompiledCatalog } from '@galanov-and-co/i18n';

import { loadCatalog } from './catalogs';

/** 10 MB (10 MiB) of UTF-8: the bound on one language's catalog in the bundle. */
export const MAX_CATALOG_BYTES = 10_485_760;

/** The UTF-8 length of a string, without `TextEncoder`. */
export function utf8Bytes(text: string): number {
  let bytes = 0;
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    bytes += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
  }
  return bytes;
}

/**
 * `locale`'s catalog. Throws `CatalogNotFoundError` when the build has none (a
 * pseudo-locale in production) and `CatalogTooLargeError` above `maxBytes`.
 */
export function catalogOf(
  locale: string,
  { load = loadCatalog, maxBytes = MAX_CATALOG_BYTES } = {},
): CompiledCatalog {
  const tag = toLocaleTag(locale);
  const catalog = load(locale);
  if (catalog === undefined)
    throw new CatalogNotFoundError(tag, { reason: 'pseudo-in-production' });
  const bytes = utf8Bytes(JSON.stringify(catalog));
  if (bytes > maxBytes) {
    const path = `src/utils/i18n/catalogs/${locale}.json`;
    throw new CatalogTooLargeError(tag, { path, bytes, pinnedBytes: 0, maxBytes });
  }
  return catalog;
}
