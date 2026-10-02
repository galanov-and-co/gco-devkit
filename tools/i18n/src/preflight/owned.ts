/**
 * The Owned files row: every file whose hash the lock holds must still be what `sync` or `translate` last wrote.
 * The one allowed edit is a catalog value marked `"manual": true` (design §4.4), and never in a pseudo-locale's catalog:
 * translate writes those from English, so none of their values is manual (decisions.md PD-111).
 */
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

import type { TranslationCatalog } from '@galanov-and-co/i18n/build';

import type { Lock } from '../lock/format.js';
import { catalogHash, isManual, messageOf, textHash, valueHash } from '../lock/hash.js';
import type { Problem } from '../problem.js';
import { LOCK_FILE, SETS_FILE } from '../product.js';
import type { Product } from '../product.js';
import { isPseudo } from '../sync/output.js';

const CATALOG = /^i18n\/([^/]+)\.json$/;

/**
 * The keys whose values differ from the lock's record, where the lock can tell: a value translate never recorded, one
 * that differs from its record, or one a person wrote (recorded `manual`) whose mark has gone.
 */
function editedKeys(catalog: TranslationCatalog, lock: Lock, tag: string): string[] {
  const entries = lock.entries[tag] ?? {};
  return Object.keys(catalog).filter((key) => {
    const value = catalog[key] as TranslationCatalog[string];
    const entry = entries[key];
    return !isManual(value) && (entry === undefined || entry.kind === 'manual' || entry.value !== valueHash(messageOf(value)));
  });
}

/**
 * A pseudo-locale's way out of a hand edit, whether or not it was committed: translate writes a deleted key again from
 * English, and `check` reports it missing until then, so the Owned row reads a deleted key as what translate wrote.
 */
const rewrite = (keys: readonly string[], file: string): string =>
  `delete ${keys.join(', ')} from ${file}, then run gco-i18n translate, which writes each from English.`;

export function ownedProblems(product: Product, lock: Lock): Problem[] {
  const problems: Problem[] = [];
  for (const file of Object.keys(lock.files).sort()) {
    const recorded = lock.files[file];
    // resolved-sets.json sits beside the catalogs, but sync writes it.
    const tag = file === SETS_FILE ? undefined : CATALOG.exec(file)?.[1];
    if (tag !== undefined && product.catalogs.has(tag)) {
      const catalog = product.catalogs.get(tag);
      // An unreadable catalog is the Catalogs row's.
      const pseudo = isPseudo(tag);
      if (typeof catalog !== 'object') continue;
      if (catalogHash(catalog, lock.entries[tag], { deletedAsRecorded: pseudo }) === recorded) continue;
      const keys = editedKeys(catalog, lock, tag);
      problems.push({
        file,
        problem: `edited by hand${keys.length > 0 ? ` (${keys.join(', ')})` : ''}; translate owns this file.`,
        // A pseudo catalog's hash moves only with a value editedKeys names: a deleted key counts as recorded and a
        // mark as its record. So no key named means the lock no longer agrees with itself.
        fix: !pseudo
          ? `mark each edited value "manual": true, or restore the file (git checkout -- ${file}).`
          : keys.length > 0
            ? rewrite(keys, file)
            : `restore ${LOCK_FILE} (git checkout -- ${LOCK_FILE}): no value in the catalog differs from the lock's entries, so the lock's record of the file changed.`,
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
  // Whether or not the lock records the file yet: translate would keep a manual value it finds.
  for (const [tag, catalog] of product.catalogs) {
    if (!isPseudo(tag) || typeof catalog !== 'object') continue;
    const keys = Object.keys(catalog).filter((key) => isManual(catalog[key]));
    if (keys.length === 0) continue;
    const file = `i18n/${tag}.json`;
    problems.push({
      file,
      language: tag,
      problem: `marks ${keys.join(', ')} "manual": true; ${tag} is a pseudo-locale, which translate writes from English, so none of its values is manual.`,
      fix: rewrite(keys, file),
    });
  }
  return problems;
}
