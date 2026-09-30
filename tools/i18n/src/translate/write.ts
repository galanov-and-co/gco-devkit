/**
 * Writing (design §4.4: "a failed or interrupted run leaves valid files; the next run translates only what is still
 * missing"). Each file is written whole to a temporary file beside it and renamed over it, so a kill leaves the old
 * bytes or the new, never a part. A language's catalog is written with its lock entries after each batch, and the
 * lock alone before each call, so the spend of a call that never returns is on disk (budget.ts).
 */
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import type { SourceCatalog, TranslationCatalog } from '@galanov-and-co/i18n/build';

import { serializeLock } from '../lock/format.js';
import type { Lock } from '../lock/format.js';
import { catalogPath, recordCatalog } from '../lock/hash.js';
import { LOCK_FILE } from '../product.js';

/** Writes `text` to `file` by rename; false when the file already holds it. */
export function writeAtomic(file: string, text: string): boolean {
  if (existsSync(file) && readFileSync(file, 'utf8') === text) return false;
  const temporary = path.join(path.dirname(file), `.${path.basename(file)}.${process.pid}.tmp`);
  writeFileSync(temporary, text);
  renameSync(temporary, file);
  return true;
}

export const writeLockFile = (root: string, lock: Lock): boolean => writeAtomic(path.join(root, LOCK_FILE), serializeLock(lock));

/** A catalog in English key order, keys English no longer has dropped: the order translate writes. */
export function ordered(catalog: TranslationCatalog, en: SourceCatalog): Record<string, TranslationCatalog[string]> {
  const out: Record<string, TranslationCatalog[string]> = {};
  for (const key of Object.keys(en)) {
    const value = catalog[key];
    if (value !== undefined) out[key] = value;
  }
  return out;
}

/**
 * Writes `tag`'s catalog and then the lock, whose entries the caller has set for it, recording the catalog's hash.
 * Returns the product-relative paths written.
 */
export function writeLanguage(root: string, lock: Lock, language: { tag: string; catalog: TranslationCatalog }): string[] {
  const file = catalogPath(language.tag);
  recordCatalog(lock, language.tag, language.catalog);
  const written: string[] = [];
  if (writeAtomic(path.join(root, file), `${JSON.stringify(language.catalog, null, 2)}\n`)) written.push(file);
  if (writeLockFile(root, lock)) written.push(LOCK_FILE);
  return written;
}
