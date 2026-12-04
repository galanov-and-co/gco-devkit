/**
 * The scaffolder's touches on a product's languages: it refuses a spec whose `i18n` block the templates cannot serve,
 * `create` drops the template's catalogs for the languages the new product does not ship, and it runs `gco-i18n sync`
 * once the components exist, so a scaffold holds every file `sync` commits and builds before its first install
 * (`devkit/how-to/sync-and-check-locales.md` §2).
 */
import { readdirSync, rmSync } from 'node:fs';
import path from 'node:path';

import {
  catalogPath,
  EN_FILE,
  formatReport,
  isNewShape,
  LOCK_FILE,
  preflight,
  readLock,
  readProduct,
  SETS_FILE,
  sync,
  updateLock,
} from '@galanov-and-co/i18n-cli';
import type { SyncResult } from '@galanov-and-co/i18n-cli';

import type { I18nBlock } from '../manifest/read.js';

/**
 * Refuse an `i18n` block that is not of the `maxTier` shape: the templates read their languages from what `sync`
 * writes, and `sync` reads only that shape.
 */
export function requireMaxTierShape(i18n: I18nBlock | undefined, specPath: string): void {
  if (isNewShape(i18n)) return;
  const found = i18n === undefined ? 'has no `i18n` block' : 'has an `i18n` block of the `locales` shape';
  throw new Error(
    `${specPath} ${found}; the website, Worker and mobile templates need the \`maxTier\` shape ` +
      '(`{ "defaultLocale": "en", "maxTier": 1 }`, devkit/how-to/sync-and-check-locales.md §1). ' +
      'Migrate the block, then run the command again.',
  );
}

/**
 * Run `gco-i18n sync`'s preflight on the product at `root` as it stands, before a command writes into it: a problem
 * throws with the tool's own report, so the command refuses with nothing written (gco-devkit#1385).
 */
export function assertProductSyncable(root: string): void {
  const { problems, ready } = preflight(readProduct(root), 'sync');
  if (ready === undefined) throw new Error(formatReport(problems, 'nothing was changed'));
}

/** Run `gco-i18n sync` on the product at `root`; a preflight problem throws with the tool's own report. */
export function syncProduct(root: string): SyncResult {
  const product = readProduct(root);
  const { problems, ready } = preflight(product, 'sync');
  if (ready === undefined) throw new Error(formatReport(problems, 'nothing was changed'));
  return sync(product, ready);
}

/**
 * Remove from the fresh scaffold at `root` what the template carries for a language the product does not ship: its
 * catalog, and its entries, signals and catalog hash in the lock. The template holds every language the registry
 * has, a product ships the ones its spec selects, and `gco-i18n check` refuses a catalog no component ships. Returns
 * the languages removed. Only `create` calls it, on files it has just copied: in a product, a catalog outside the
 * set is the owner's to delete.
 */
export function dropUnshippedLanguages(root: string): string[] {
  const product = readProduct(root);
  const { problems, ready } = preflight(product, 'sync');
  if (ready === undefined) throw new Error(formatReport(problems, 'nothing was changed'));
  const shipped = new Set(ready.languages);
  const lockFile = path.join(root, LOCK_FILE);
  const lock = readLock(lockFile);
  const held = readdirSync(path.join(root, path.dirname(EN_FILE)))
    .filter((name) => name.endsWith('.json') && catalogPath(name.slice(0, -'.json'.length)) !== SETS_FILE)
    .map((name) => name.slice(0, -'.json'.length));
  const recorded = Object.keys(lock.files)
    .filter((file) => file !== SETS_FILE && file === catalogPath(path.basename(file, '.json')))
    .map((file) => path.basename(file, '.json'));
  const dropped = [...new Set([...held, ...Object.keys(lock.entries), ...Object.keys(lock.languages), ...recorded])]
    .filter((tag) => !shipped.has(tag))
    .sort();
  if (dropped.length === 0) return dropped;
  for (const tag of dropped) rmSync(path.join(root, catalogPath(tag)), { force: true });
  updateLock(lockFile, (current) => {
    for (const tag of dropped) {
      delete current.entries[tag];
      delete current.languages[tag];
      delete current.files[catalogPath(tag)];
    }
  });
  return dropped;
}
