/**
 * The copies: a key `en.json` marks `translate: false` holds the English in every language, recorded with kind `copy`.
 * No model writes one, so `sync` makes them all, and `translate` makes the ones its languages still lack.
 */
import type { SourceCatalog, TranslationCatalog } from '@galanov-and-co/i18n/build';

import type { Entry } from '../lock/format.js';
import { messageOf, sourceHash, valueHash } from '../lock/hash.js';

type Value = TranslationCatalog[string];

/** Whether every language holds a copy of `english`, not a translation. */
export const isCopied = (english: SourceCatalog[string] | undefined): boolean => english?.['translate'] === false;

/** Whether a copied key's `value` or its lock `entry` is missing or not the current English's; `hash` is `english`'s source hash. */
export const copyDue = (english: SourceCatalog[string], held: { value: Value | undefined; entry: Entry | undefined; hash: string }): boolean =>
  held.value === undefined || messageOf(held.value) !== english.message || held.entry?.kind !== 'copy' || held.entry.source !== held.hash;

/** The copied keys of `en` that `catalog` or its lock `entries` do not hold as they are now. */
export function dueCopies(en: SourceCatalog, catalog: TranslationCatalog, entries: Readonly<Record<string, Entry>> = {}): string[] {
  return Object.entries(en)
    .filter(([key, english]) => isCopied(english) && copyDue(english, { value: catalog[key], entry: entries[key], hash: sourceHash(english) }))
    .map(([key]) => key);
}

/** Writes the copies of `keys` into `catalog` and `entries`. */
export function writeCopies(en: SourceCatalog, keys: readonly string[], into: { catalog: Record<string, Value>; entries: Record<string, Entry> }): void {
  for (const key of keys) {
    const english = en[key]!;
    into.catalog[key] = english.message;
    into.entries[key] = { source: sourceHash(english), value: valueHash(english.message), kind: 'copy' };
  }
}
