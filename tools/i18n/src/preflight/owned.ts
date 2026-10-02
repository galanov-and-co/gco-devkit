/**
 * The Owned files row: every `sync` output whose hash the lock holds must still be what `sync` wrote, and every
 * catalog the lock records must agree, key by key, with the lock's entries. The one allowed edit is a catalog value
 * marked `"manual": true` (design §4.4), and never in a pseudo-locale's catalog: translate writes those from English,
 * so none of their values is manual (decisions.md PD-111). The lock is no tamper seal: a value edited together with
 * its entry passes (PD-113).
 */
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

import type { TranslationCatalog } from '@galanov-and-co/i18n/build';

import type { Lock } from '../lock/format.js';
import { isManual, messageOf, textHash, valueHash } from '../lock/hash.js';
import type { Problem } from '../problem.js';
import { LOCK_FILE, SETS_FILE } from '../product.js';
import type { Product } from '../product.js';
import { isPseudo } from '../sync/output.js';

const CATALOG = /^i18n\/([^/]+)\.json$/;

/**
 * The keys whose values differ from the lock's entries, split by the way out. `unrecorded`: a value with no entry,
 * which translate writes again once it is deleted. `edited`: a value that differs from its entry, one a person wrote
 * (recorded `manual`) whose mark has gone, and, outside a pseudo-locale, a recorded value deleted. A pseudo-locale's
 * deleted key is no edit: translate writes it again from English.
 */
function editedKeys(catalog: TranslationCatalog, lock: Lock, tag: string): { unrecorded: string[]; edited: string[] } {
  const entries = lock.entries[tag] ?? {};
  const unrecorded: string[] = [];
  const edited: string[] = [];
  for (const key of Object.keys(catalog)) {
    const value = catalog[key] as TranslationCatalog[string];
    const entry = entries[key];
    if (isManual(value)) continue;
    if (entry === undefined) unrecorded.push(key);
    else if (entry.kind === 'manual' || entry.value !== valueHash(messageOf(value))) edited.push(key);
  }
  if (!isPseudo(tag)) edited.push(...Object.keys(entries).filter((key) => catalog[key] === undefined && entries[key]?.kind !== 'manual'));
  return { unrecorded, edited };
}

/**
 * The way out for a key translate writes again once deleted: any key of a pseudo-locale, and a value with no lock
 * entry. `check` reports a deleted key missing until translate runs.
 */
const rewrite = (keys: readonly string[], file: string): string =>
  `delete ${keys.join(', ')} from ${file}, then run gco-i18n translate, which writes each from English.`;

/**
 * A real language's way out of an edited value. Two branches that translated neighbouring keys conflict on the lock's
 * entry lines, and a merge that takes one side's lines over both sides' catalogs leaves values that differ from their
 * entries; restoring the file then changes nothing, so the fix names the merge recovery too (decisions.md PD-12).
 */
const reconcile = (file: string): string =>
  `mark each edited value "manual": true, or restore the file (git checkout -- ${file}). After a merge, take ${LOCK_FILE} ` +
  `and every catalog but i18n/en.json from one side's pre-merge commit, HEAD^1 for yours or HEAD^2 for the other ` +
  `branch's (MERGE_HEAD before committing; never your branch's name) (git checkout <side> -- ${LOCK_FILE} ` +
  'i18n/<tag>.json …), then run gco-i18n sync and gco-i18n translate.';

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
      // Decided per key, from the values against the lock's entries; the catalog's own recorded hash is not compared,
      // so a merge that takes one side's hash over both sides' entries is no edit (decisions.md PD-12, PD-113).
      const { unrecorded, edited } = editedKeys(catalog, lock, tag);
      const refuse = (keys: readonly string[], fix: string): void => {
        if (keys.length > 0) problems.push({ file, problem: `edited by hand (${keys.join(', ')}); translate owns this file.`, fix });
      };
      if (pseudo) refuse([...unrecorded, ...edited], rewrite([...unrecorded, ...edited], file));
      else {
        refuse(unrecorded, `${rewrite(unrecorded, file).slice(0, -1)}; or mark each "manual": true to keep your own value.`);
        refuse(edited, reconcile(file));
      }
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
