/**
 * The hashes the lock records: an English entry's source, a written value, and an owned file.
 */
import type { SourceCatalog, TranslationCatalog } from '@galanov-and-co/i18n/build';
import { getPseudoLocale } from '@galanov-and-co/i18n/registry';

import { canonical, digest } from './format.js';
import type { Entry, Lock } from './format.js';

/** What a translation depends on: the English, its context, placeholders, `maxLength` and tone. */
export function sourceHash(entry: SourceCatalog[string]): string {
  const { message, context, placeholders, maxLength, tone } = entry;
  return digest(canonical({ context, maxLength, message, placeholders, tone }));
}

export const valueHash = (message: string): string => digest(message);

export const messageOf = (value: TranslationCatalog[string]): string =>
  typeof value === 'string' ? value : value.message;

export const isManual = (value: TranslationCatalog[string] | undefined): boolean =>
  typeof value === 'object' && value['manual'] === true;

/**
 * A catalog's owned-file hash: each key with its value hash, over every value not marked `"manual": true`, so
 * editing a value and marking it manual is the one edit the Owned files row allows (design §4.4). A key given for
 * `recorded` counts with the value hash the lock recorded instead: a value translate wrote and a person has since
 * marked manual. With `deletedAsRecorded`, so does a recorded key the catalog no longer has, unless it was manual.
 */
export function catalogHash(
  catalog: TranslationCatalog,
  recorded: Readonly<Record<string, Entry>> = {},
  { deletedAsRecorded = false }: { readonly deletedAsRecorded?: boolean } = {},
): string {
  const pairs: [string, string][] = [];
  const keys = new Set(Object.keys(catalog));
  // A key deleted from the catalog counts as the value translate recorded, so deleting a value is not an edit.
  if (deletedAsRecorded) for (const [key, entry] of Object.entries(recorded)) if (entry.kind !== 'manual') keys.add(key);
  for (const key of [...keys].sort()) {
    const value = catalog[key];
    if (value === undefined) pairs.push([key, (recorded[key] as Entry).value]);
    else if (!isManual(value)) pairs.push([key, valueHash(messageOf(value))]);
    else {
      const entry = recorded[key];
      if (entry !== undefined && entry.kind !== 'manual') pairs.push([key, entry.value]);
    }
  }
  return digest(JSON.stringify(pairs));
}

export const textHash = (text: string): string => digest(text);

export const catalogPath = (tag: string): string => `i18n/${tag}.json`;

/**
 * Records `catalog` as written for `tag`, after its entries: what translate does after writing a catalog. A
 * pseudo-locale's is hashed as the Owned row compares it, a deleted key counting as its record.
 */
export function recordCatalog(lock: Lock, tag: string, catalog: TranslationCatalog): void {
  lock.files[catalogPath(tag)] = catalogHash(catalog, lock.entries[tag], { deletedAsRecorded: getPseudoLocale(tag) !== undefined });
}
