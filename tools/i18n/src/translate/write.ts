/**
 * Writing (design §4.4: "a failed or interrupted run leaves valid files; the next run translates only what is still
 * missing"). Each file is written whole to a temporary file beside it and renamed over it, so a kill leaves the old
 * bytes or the new, never a part. A language's catalog and the lock recording its hash change together: both
 * temporaries are written first, the catalog's before the lock's, then the catalog is renamed, then the lock. The lock
 * alone is written before each call, so the spend of a call that never returns is on disk (budget.ts).
 *
 * A kill between the two renames would leave a catalog the lock does not record, which the preflight refuses as a
 * hand edit; `recover` runs first in every translate run and finishes or undoes what a killed run left.
 *
 * Every lock write, and `recover`, runs under the lock's hold (lock/hold.ts), so the fixed temporary names are this
 * process's alone while it writes, and a concurrent sync's changes to the lock are folded in first (lock/shared.ts).
 */
import { existsSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import type { SourceCatalog, TranslationCatalog } from '@galanov-and-co/i18n/build';

import { parseLock, serializeLock } from '../lock/format.js';
import { catalogPath, recordCatalog } from '../lock/hash.js';
import { holding } from '../lock/hold.js';
import { lockText, reconcile } from '../lock/shared.js';
import type { Tracked } from '../lock/shared.js';
import { LOCK_FILE } from '../product.js';

const temporaryOf = (file: string): string => path.join(path.dirname(file), `.${path.basename(file)}.tmp`);

/** Writes `text` to `file`'s temporary; false when the file already holds it. */
function stage(file: string, text: string): boolean {
  if (existsSync(file) && readFileSync(file, 'utf8') === text) return false;
  writeFileSync(temporaryOf(file), text);
  return true;
}

const commit = (file: string): void => renameSync(temporaryOf(file), file);

/**
 * Under the lock's hold: folds into `tracked.lock` what another process wrote since this run last read or wrote it,
 * runs `write` with the lock's text, and records that text as the new base.
 */
function underHold<T>(root: string, tracked: Tracked, write: (lockFile: string, text: string) => T): T {
  const lockFile = path.join(root, LOCK_FILE);
  return holding(lockFile, () => {
    reconcile(tracked, lockText(lockFile));
    const text = serializeLock(tracked.lock);
    const result = write(lockFile, text);
    tracked.base = text;
    return result;
  });
}

/** Writes the tracked lock by rename; false when the file already holds it. */
export const writeLockFile = (root: string, tracked: Tracked): boolean =>
  underHold(root, tracked, (lockFile, text) => {
    if (!stage(lockFile, text)) return false;
    commit(lockFile);
    return true;
  });

/** A catalog in English key order, keys English no longer has dropped: the order translate writes. */
export function ordered(catalog: TranslationCatalog, en: SourceCatalog): Record<string, TranslationCatalog[string]> {
  const out: Record<string, TranslationCatalog[string]> = {};
  for (const key of Object.keys(en)) {
    const value = catalog[key];
    if (value !== undefined) out[key] = value;
  }
  return out;
}

/** A language's catalog as `writeLanguage` writes it. */
export interface WrittenLanguage {
  readonly tag: string;
  readonly catalog: TranslationCatalog;
  // quality-check: plants
  /** The run's planted keys (the plants quality check), which reach neither the catalog nor the lock. */
  readonly planted?: ReadonlyMap<string, unknown>;
}

/**
 * Writes `tag`'s catalog and then the lock, whose entries the caller has set for it, recording the catalog's hash.
 * Returns the product-relative paths written.
 */
export function writeLanguage(root: string, tracked: Tracked, language: WrittenLanguage): string[] {
  const { lock } = tracked;
  const file = catalogPath(language.tag);
  // quality-check: plants
  // A planted key reaches neither the catalog nor the lock.
  const planted = language.planted ?? new Map<string, unknown>();
  // quality-check: plants
  for (const key of planted.keys()) delete lock.entries[language.tag]?.[key];
  let { catalog } = language;
  // quality-check: plants
  catalog = Object.fromEntries(Object.entries(catalog).filter(([key]) => !planted.has(key)));
  recordCatalog(lock, language.tag, catalog);
  const catalogFile = path.join(root, file);
  return underHold(root, tracked, (lockFile, text) => {
    const catalogChanged = stage(catalogFile, `${JSON.stringify(catalog, null, 2)}\n`);
    const lockChanged = stage(lockFile, text);
    if (catalogChanged) commit(catalogFile);
    if (lockChanged) commit(lockFile);
    return [...(catalogChanged ? [file] : []), ...(lockChanged ? [LOCK_FILE] : [])];
  });
}

/**
 * Finishes or undoes a killed run's write. A catalog temporary still present means no rename happened: every
 * temporary is removed. Otherwise a lock temporary that parses is the lock of a catalog already renamed (or of a
 * lock-only write) and is renamed into place; one that does not parse was cut short and is removed. Returns the
 * product-relative paths it renamed or removed.
 */
export function recover(root: string): string[] {
  const dir = path.join(root, 'i18n');
  if (!existsSync(dir)) return [];
  const lockFile = path.join(root, LOCK_FILE);
  return holding(lockFile, () => recoverHeld(root, lockFile));
}

function recoverHeld(root: string, lockFile: string): string[] {
  const dir = path.join(root, 'i18n');
  const lockTemporary = temporaryOf(lockFile);
  const catalogs = readdirSync(dir).filter((name) => /^\..+\.json\.tmp$/.test(name));
  const touched: string[] = [];
  const remove = (file: string): void => {
    unlinkSync(file);
    touched.push(path.relative(root, file));
  };
  for (const name of catalogs) remove(path.join(dir, name));
  if (!existsSync(lockTemporary)) return touched;
  let complete = catalogs.length === 0;
  if (complete) {
    try {
      parseLock(readFileSync(lockTemporary, 'utf8'), LOCK_FILE);
    } catch {
      complete = false;
    }
  }
  if (!complete) remove(lockTemporary);
  else {
    renameSync(lockTemporary, lockFile);
    touched.push(LOCK_FILE);
  }
  return touched;
}
