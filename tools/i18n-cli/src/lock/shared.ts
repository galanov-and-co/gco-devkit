/**
 * The lock as several processes write it. Every writer takes the lock's hold (hold.ts), reads the lock as it is on disk
 * now, applies only its own changes to that, and writes it back by rename, so no writer loses another's update.
 *
 * - `sync` and `lock import` change the lock in one step: `updateLock`.
 * - `translate` changes its in-memory lock throughout a run and writes it many times. It tracks the text it last read
 *   or wrote (`Tracked.base`); at each write `reconcile` folds into its lock every record another process changed
 *   since, keeping its own wherever it changed the same record.
 */
import { existsSync, readFileSync } from 'node:fs';

import { canonical, emptyLock, parseLock, readLock, writeLock } from './format.js';
import type { Lock } from './format.js';
import { holding } from './hold.js';
import type { HoldOptions } from './hold.js';

/**
 * Re-reads `file` under its hold, applies `change` to that lock and writes it back. Returns the lock written and
 * whether the file changed.
 */
export function updateLock(file: string, change: (lock: Lock) => void, options?: HoldOptions): { lock: Lock; written: boolean } {
  return holding(
    file,
    () => {
      const lock = readLock(file);
      change(lock);
      return { lock, written: writeLock(file, lock) };
    },
    options,
  );
}

/**
 * A lock a long run keeps in memory, and the lock as the run last read or wrote it, serialized; undefined when there
 * was no lock file.
 */
export interface Tracked {
  readonly lock: Lock;
  base: string | undefined;
}

type Section = Record<string, unknown>;

/** In `mine`, each record another writer changed from `base` to `disk` and this run left as it was in `base`. */
function fold(mine: Section, base: Section, disk: Section): void {
  for (const key of new Set([...Object.keys(base), ...Object.keys(disk)])) {
    const left = key in mine ? canonical(mine[key]) : undefined;
    const was = key in base ? canonical(base[key]) : undefined;
    if (left !== was) continue;
    if (key in disk) mine[key] = disk[key];
    else delete mine[key];
  }
}

/**
 * Folds into `tracked.lock`, in place, every record another process changed in `text` (the file now) since
 * `tracked.base`: an entry per (language, unit), a file hash, a language record or a ledger record. Where this run
 * changed the same record, its own stays. A language's entry map keeps its identity, since a run holds it while it
 * works. Call it under the hold.
 */
export function reconcile(tracked: Tracked, text: string | undefined): void {
  if (text === tracked.base) return;
  const { lock } = tracked;
  const base = tracked.base === undefined ? emptyLock() : parseLock(tracked.base, 'translate.lock');
  const disk = text === undefined ? emptyLock() : parseLock(text, 'translate.lock');
  fold(lock.files, base.files, disk.files);
  fold(lock.languages, base.languages, disk.languages);
  fold(lock.ledger, base.ledger, disk.ledger);
  for (const tag of new Set([...Object.keys(base.entries), ...Object.keys(disk.entries)])) {
    const entries = (lock.entries[tag] ??= {});
    fold(entries, base.entries[tag] ?? {}, disk.entries[tag] ?? {});
    if (Object.keys(entries).length === 0 && disk.entries[tag] === undefined) delete lock.entries[tag];
  }
}

/** The lock file's text, or undefined when there is none. */
export const lockText = (file: string): string | undefined => (existsSync(file) ? readFileSync(file, 'utf8') : undefined);
