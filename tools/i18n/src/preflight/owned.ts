/**
 * The Owned files row: every file whose hash the lock holds must still be what `sync` or `translate` last wrote.
 * The one allowed edit is a catalog value marked `"manual": true` (design §4.4).
 */
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

import type { TranslationCatalog } from '@galanov-and-co/i18n/build';

import type { Lock } from '../lock/format.js';
import { catalogHash, isManual, messageOf, textHash, valueHash } from '../lock/hash.js';
import type { Problem } from '../problem.js';
import { SETS_FILE } from '../product.js';
import type { Product } from '../product.js';

const CATALOG = /^i18n\/([^/]+)\.json$/;

/** The keys whose values differ from the lock's record, where the lock can tell. */
function editedKeys(catalog: TranslationCatalog, lock: Lock, tag: string): string[] {
  const entries = lock.entries[tag] ?? {};
  return Object.keys(catalog).filter((key) => {
    const value = catalog[key] as TranslationCatalog[string];
    const entry = entries[key];
    return !isManual(value) && (entry === undefined || entry.value !== valueHash(messageOf(value)));
  });
}

export function ownedProblems(product: Product, lock: Lock): Problem[] {
  const problems: Problem[] = [];
  for (const file of Object.keys(lock.files).sort()) {
    const recorded = lock.files[file];
    // resolved-sets.json sits beside the catalogs, but sync writes it.
    const tag = file === SETS_FILE ? undefined : CATALOG.exec(file)?.[1];
    if (tag !== undefined && product.catalogs.has(tag)) {
      const catalog = product.catalogs.get(tag);
      // An unreadable catalog is the Catalogs row's.
      if (typeof catalog !== 'object' || catalogHash(catalog, lock.entries[tag]) === recorded) continue;
      const keys = editedKeys(catalog, lock, tag);
      problems.push({
        file,
        problem: `edited by hand${keys.length > 0 ? ` (${keys.join(', ')})` : ''}; translate owns this file.`,
        fix: `mark each edited value "manual": true, or restore the file (git checkout -- ${file}).`,
      });
    } else if (tag === undefined) {
      const at = path.join(product.root, file);
      // A deleted surface is not an edit: sync writes it again, and check reports it out of date.
      if (!existsSync(at) || textHash(readFileSync(at, 'utf8')) === recorded) continue;
      problems.push({
        file,
        problem: 'edited by hand; sync owns this file.',
        fix: `restore it (git checkout -- ${file}), make the change in .gco.spec.json, then run sync.`,
      });
    }
  }
  return problems;
}
