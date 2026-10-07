/**
 * `gco-i18n lock import --from <lock> [--into <lock>]`: merges one lock's translations into another (Phase 12 step
 * 10 merges a scaffold's lock into the template's). It reads and writes the two lock files only: no spec, no
 * preflight, since the template's lock has no spec beside it.
 *
 * Imported, for every language of this tool's registry (so no pseudo-locale, and none the registry excluded since the
 * source was written; the result names those as skipped): each (unit, language) entry, replacing the target's; each
 * language's signals and verdict; and the source's hash of `i18n/<tag>.json`, because the caller copies those
 * catalogs beside the lock byte for byte, so the Owned files row protects them in the target. Dropped: the source's
 * go-ahead ledger and every other owned-file hash (the sync surfaces and the pseudo-locale catalogs), which describe
 * the product that wrote them; the target keeps its own. The pseudo-locales are written from each product's own
 * `en.json`, so the target keeps its catalogs and entries for them.
 */
import { existsSync } from 'node:fs';

import { getLanguage, getPseudoLocale } from '@galanov-and-co/i18n/registry';

import { canonical, readLock } from './format.js';
import type { Lock } from './format.js';
import { catalogPath } from './hash.js';
import { updateLock } from './shared.js';

export interface ImportResult {
  /** `<language> <unit>` for each entry the import added or changed, sorted. */
  readonly changed: readonly string[];
  /** The source's languages this tool's registry does not ship (excluded since, or unknown), sorted: none is imported. */
  readonly skipped: readonly string[];
  /** Whether the target file was rewritten. */
  readonly written: boolean;
}

/** @throws Error naming the path when either file does not exist; nothing is created. */
export function importLock(from: string, into: string): ImportResult {
  for (const file of [from, into]) {
    if (!existsSync(file)) throw new Error(`${file}: no such lock; lock import creates no file`);
  }
  const source = readLock(from);
  const changed: string[] = [];
  // The registry's languages alone: no pseudo-locale, and none the registry excluded since the source was written.
  const shipped = (tag: string): boolean => getLanguage(tag) !== undefined;
  const skipped = [...new Set([...Object.keys(source.entries), ...Object.keys(source.languages)])]
    .filter((tag) => !shipped(tag) && getPseudoLocale(tag) === undefined)
    .sort();
  const merge = (target: Lock): void => {
    const languages = Object.keys(source.entries).filter(shipped);
    for (const tag of languages) {
      const entries = (target.entries[tag] ??= {});
      for (const [unit, entry] of Object.entries(source.entries[tag] ?? {})) {
        const before = entries[unit];
        if (before === undefined || canonical(before) !== canonical(entry)) changed.push(`${tag} ${unit}`);
        entries[unit] = entry;
      }
      const hash = source.files[catalogPath(tag)];
      if (hash !== undefined) target.files[catalogPath(tag)] = hash;
    }
    for (const [tag, record] of Object.entries(source.languages)) {
      if (shipped(tag)) target.languages[tag] = record;
    }
  };
  // The target is read under its hold, so a sync writing it at the same time keeps its update (shared.ts).
  const { written } = updateLock(into, merge);
  return { changed: changed.sort(), skipped, written };
}
