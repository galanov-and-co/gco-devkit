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
import { SETS_FILE } from '../product.js';
import type { Product } from '../product.js';
import { isPseudo } from '../sync/output.js';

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

/**
 * A pseudo-locale's keys the lock records as `manual`: a translate before PD-111 settled the mark, so the committed file
 * carries it and restoring the file brings it back.
 */
const settledManual = (catalog: TranslationCatalog, lock: Lock, tag: string): string[] =>
  Object.keys(catalog).filter((key) => lock.entries[tag]?.[key]?.kind === 'manual');

/** The way out when restoring cannot help: translate writes a deleted key again, from English. */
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
      if (typeof catalog !== 'object' || catalogHash(catalog, lock.entries[tag]) === recorded) continue;
      const keys = editedKeys(catalog, lock, tag);
      const settled = isPseudo(tag) ? settledManual(catalog, lock, tag) : [];
      problems.push({
        file,
        problem: `edited by hand${keys.length > 0 ? ` (${keys.join(', ')})` : ''}; translate owns this file.`,
        fix: !isPseudo(tag)
          ? `mark each edited value "manual": true, or restore the file (git checkout -- ${file}).`
          : settled.length > 0
            ? rewrite([...new Set([...settled, ...keys])], file)
            : `restore the file (git checkout -- ${file}); a pseudo-locale takes no "manual" value.`,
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
    // Restoring brings the mark back when the lock settled it, or when no translate recorded the file.
    const committed = lock.files[file] === undefined || keys.some((key) => lock.entries[tag]?.[key]?.kind === 'manual');
    problems.push({
      file,
      language: tag,
      problem: `marks ${keys.join(', ')} "manual": true; ${tag} is a pseudo-locale, which translate writes from English, so none of its values is manual.`,
      fix: committed
        ? rewrite(keys, file)
        : `restore the file (git checkout -- ${file}); if the committed file carries the mark, ${rewrite(keys, file)}`,
    });
  }
  return problems;
}
