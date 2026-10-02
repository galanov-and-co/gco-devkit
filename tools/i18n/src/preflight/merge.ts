/**
 * The merge recovery (decisions.md PD-12): when two branches' lock lines conflict, take the lock and every file it
 * records from one side, keep the merged `i18n/en.json`, then sync and translate. The paths come from the user's own
 * lock, so the command copies as printed; `git restore` removes a path the side lacks, where `git checkout` refuses.
 */
import { EN_FILE, LOCK_FILE } from '../product.js';

/** A line git writes into a conflicted file. */
export const CONFLICT_MARKER = /^(<{7} |={7}$|>{7} |\|{7} )/m;

/**
 * The files a lock's `files` section records, read line by line so a lock with conflict markers yields both sides'.
 */
export function lockedPaths(text: string): string[] {
  const paths = new Set<string>();
  let section: string | undefined;
  for (const line of text.split('\n')) {
    const top = /^ {2}"([a-z]+)": /.exec(line);
    if (top !== null) section = top[1];
    const file = section === 'files' ? /^ {4}"([^"]+)": "/.exec(line) : null;
    if (file !== null) paths.add(file[1] as string);
  }
  return [...paths];
}

/**
 * The recovery as one sentence, naming each side by what git calls it before and after the merge commit. `conflicted`:
 * the file holds conflict markers, so the merge is certain and a plain restore fails on the unmerged path.
 */
export function mergeRecovery(files: readonly string[], conflicted = false): string {
  const paths = [LOCK_FILE, ...[...new Set(files)].filter((file) => file !== EN_FILE && file !== LOCK_FILE).sort()];
  const run =
    `run git restore --source=<side> --staged --worktree -- ${paths.join(' ')}, then gco-i18n sync and gco-i18n ` +
    'translate, where <side> is HEAD^1 for yours or HEAD^2 for theirs once the merge is committed, HEAD or MERGE_HEAD before.';
  return conflicted ? `take every file the lock records from one side of the merge: ${run}` : `If this follows a merge, ${run}`;
}
