/**
 * The Owned files row: every `sync` output whose hash the lock holds must still be what `sync` wrote, and every
 * catalog translate wrote must agree, key by key, with the lock's entries: one the lock's `files` lists, and a
 * shipped language's that holds a key the lock has an entry for. The one allowed edit is a catalog value marked
 * `"manual": true`, and never in a pseudo-locale's catalog: translate writes those from English, so none of their
 * values is manual. A `translate: false` text is `sync`'s copy of the English: one that is the English passes whatever
 * its entry says, and a deleted one is no edit, since the next sync writes both again. The lock is no tamper seal: a
 * value edited together with its entry passes. A sync output that differs from its recorded hash but equals what sync
 * would write now is sync's own output, as a merge leaves it, so it passes too; the next sync records its hash.
 */
import type { SourceCatalog, TranslationCatalog } from '@galanov-and-co/i18n/build';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { SYNC, TRANSLATE_WITHOUT_MODEL, translateWithGoAhead } from '../command.js';
import type { Lock } from '../lock/format.js';
import { catalogPath, isManual, messageOf, textHash, valueHash } from '../lock/hash.js';
import type { Problem } from '../problem.js';
import { SETS_FILE } from '../product.js';
import type { Product } from '../product.js';
import { isPseudo } from '../sync/output.js';
import { isCopied } from '../translate/copies.js';
import { CONFLICT_MARKER, SEE_RECOVERY, TAKE_ONE_SIDE } from './merge.js';

const CATALOG = /^i18n\/([^/]+)\.json$/;

/**
 * The keys whose values differ from the lock's entries, split by the way out; a value marked `"manual": true` is in
 * none. `unrecorded`: a value with no entry. `edited`: a value that differs from its entry, or one a person wrote
 * (recorded `manual`) whose mark has gone. `deleted`: outside a pseudo-locale, a key with an entry that is not
 * `manual`, absent while English still has it. A pseudo-locale's deleted key is no edit: translate writes it again
 * from English; nor is a key English dropped, which check's orphan fix deletes, nor a `translate: false` key, which
 * sync writes again. `copied`: a `translate: false` key among the first two whose value is not the English either.
 */
function editedKeys(
  tag: string,
  catalog: TranslationCatalog,
  { lock, english }: { lock: Lock; english: SourceCatalog },
): { unrecorded: string[]; edited: string[]; copied: string[]; deleted: string[] } {
  const entries = lock.entries[tag] ?? {};
  const unrecorded: string[] = [];
  const edited: string[] = [];
  const copied: string[] = [];
  for (const key of Object.keys(catalog)) {
    const value = catalog[key]!;
    const entry = Object.hasOwn(entries, key) ? entries[key] : undefined;
    if (isManual(value)) continue;
    const differs = entry === undefined || entry.kind === 'manual' || entry.value !== valueHash(messageOf(value));
    if (!differs) continue;
    const source = Object.hasOwn(english, key) ? english[key] : undefined;
    if (isCopied(source)) {
      if (messageOf(value) !== source?.message) copied.push(key);
    } else if (entry === undefined) unrecorded.push(key);
    else edited.push(key);
  }
  const deleted = isPseudo(tag)
    ? []
    : Object.keys(entries).filter((key) => !Object.hasOwn(catalog, key) && entries[key]?.kind !== 'manual' && Object.hasOwn(english, key) && !isCopied(english[key]));
  return { unrecorded, edited, copied, deleted };
}

/** The way out for a value a run writes again once it is gone: `command` writes it from English. */
const rewrite = (keys: readonly string[], file: string, command: string): string =>
  `delete ${keys.join(', ')} from ${file}, then run ${command}, which writes each from English.`;

/** The keys of a catalog whose value is no message: neither a string nor an object with a `message` string. */
export const shapeless = (catalog: TranslationCatalog): string[] =>
  Object.keys(catalog).filter((key) => {
    const value: unknown = catalog[key];
    return typeof value !== 'string' && (typeof value !== 'object' || value === null || typeof (value as { message?: unknown }).message !== 'string');
  });

/**
 * The paths `recorded` in the lock's `files` and the catalog of each language in `languages` that holds a key the lock
 * has an entry for: the list the Owned row's walk and the merge recovery start from. Sync drops a catalog's line while
 * no component ships the language and keeps its entries, and a translate that writes the catalog records the line
 * again. A catalog holding no such key, or only sync's copies (kind `copy`), is one translate has yet to write.
 */
export function ownedFiles(product: Product, recorded: readonly string[], languages: readonly string[]): string[] {
  const entries = typeof product.lock === 'object' ? product.lock.entries : {};
  const translated = languages.filter((tag) => {
    const catalog = product.catalogs.get(tag);
    const recordedOf = entries[tag] ?? {};
    return typeof catalog === 'object' && Object.keys(catalog).some((key) => Object.hasOwn(recordedOf, key) && recordedOf[key]?.kind !== 'copy');
  });
  return [...new Set([...recorded, ...translated.map(catalogPath)])].sort();
}

/** What the Owned row needs beyond the lock. */
export interface OwnedContext {
  /** Every language some component ships. */
  readonly languages: readonly string[];
  /** What sync would write now for each committed output, or undefined when the spec or English cannot say. */
  readonly regenerate: () => ReadonlyMap<string, string> | undefined;
}

export function ownedProblems(product: Product, lock: Lock, context: OwnedContext): Problem[] {
  const problems: Problem[] = [];
  // Two branches that translated neighbouring keys conflict on the lock's entry lines, and taking either side's lines
  // leaves values that differ from their entries, which no restore changes.
  const merge = SEE_RECOVERY;
  const english = typeof product.en === 'object' ? product.en : {};
  let regenerated: ReadonlyMap<string, string> | undefined | null = null;
  for (const file of ownedFiles(product, Object.keys(lock.files), context.languages)) {
    const recorded = lock.files[file];
    // resolved-sets.json sits beside the catalogs, but sync writes it.
    const tag = file === SETS_FILE ? undefined : CATALOG.exec(file)?.[1];
    if (tag !== undefined && product.catalogs.has(tag)) {
      const catalog = product.catalogs.get(tag);
      // An unreadable catalog is the Catalogs row's, and so is one holding a value that is no message.
      if (typeof catalog !== 'object' || shapeless(catalog).length > 0) continue;
      // Decided per key, from the values against the lock's entries; the catalog's own recorded hash is not compared,
      // so a merge that takes one side's hash over both sides' entries is no edit.
      const { unrecorded, edited, copied, deleted } = editedKeys(tag, catalog, { lock, english });
      const refuse = (keys: readonly string[], fix: string): void => {
        if (keys.length > 0) problems.push({ file, problem: `edited by hand (${keys.join(', ')}); translate owns this file.`, fix });
      };
      if (copied.length > 0) {
        problems.push({ file, problem: `edited by hand (${copied.join(', ')}); it is "translate": false, so sync copies it from English.`, fix: rewrite(copied, file, SYNC) });
      }
      if (isPseudo(tag)) refuse([...unrecorded, ...edited], rewrite([...unrecorded, ...edited], file, TRANSLATE_WITHOUT_MODEL));
      else {
        refuse(unrecorded, `${rewrite(unrecorded, file, translateWithGoAhead()).slice(0, -1)}; or mark each "manual": true to keep your own value. ${merge}`);
        refuse(edited, `mark each edited value "manual": true, or restore the file (git checkout -- ${file}). ${merge}`);
        if (deleted.length > 0) {
          problems.push({
            file,
            problem: `deletes ${deleted.join(', ')}, which English still has; translate owns this file.`,
            fix: `restore the file (git checkout -- ${file}). ${merge}`,
          });
        }
      }
    } else if (tag === undefined) {
      const at = path.join(product.root, file);
      // A deleted surface is not an edit: sync writes it again, and check reports it out of date.
      if (!existsSync(at)) continue;
      const content = readFileSync(at, 'utf8');
      if (textHash(content) === recorded) continue;
      // Computed once, and only for a mismatch: what a merge of two syncs leaves is what sync writes now.
      if (regenerated === null) regenerated = context.regenerate();
      if (regenerated?.get(file) === content) continue;
      problems.push(
        CONFLICT_MARKER.test(content)
          ? { file, problem: 'has merge conflict markers; sync owns this file.', fix: TAKE_ONE_SIDE }
          : {
              file,
              problem: 'edited by hand; sync owns this file.',
              fix: `restore it (git checkout -- ${file}), make the change in .gco.spec.json, then run sync. ${merge}`,
            },
      );
    }
  }
  // Whether or not the lock records the file yet: translate would keep a manual value it finds.
  for (const [tag, catalog] of product.catalogs) {
    if (!isPseudo(tag) || typeof catalog !== 'object' || shapeless(catalog).length > 0) continue;
    const keys = Object.keys(catalog).filter((key) => isManual(catalog[key]));
    if (keys.length === 0) continue;
    const file = `i18n/${tag}.json`;
    problems.push({
      file,
      language: tag,
      problem: `marks ${keys.join(', ')} "manual": true; ${tag} is a pseudo-locale, which translate writes from English, so none of its values is manual.`,
      fix: rewrite(keys, file, TRANSLATE_WITHOUT_MODEL),
    });
  }
  return problems;
}
