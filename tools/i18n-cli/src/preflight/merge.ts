/**
 * The merge recovery (decisions.md PD-12): when two branches' lock lines conflict, take the lock and every file it
 * records from one side, keep the merged `i18n/en.json`, then sync and translate. The paths come from the user's own
 * lock, so the command copies as printed. It is printed once per report: at 216 languages it names some 230 paths.
 * `git restore` removes a path the index has and the side lacks, where `git checkout` refuses.
 */
import { execFileSync } from 'node:child_process';

import { translateWithGoAhead } from '../command.js';
import type { Problem } from '../problem.js';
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

/** How every refusal that points at the recovery ends; the report prints the recovery once, last. */
const POINTER = 'see the merge recovery below.';
/** A refusal that a merge may have caused. */
export const SEE_RECOVERY = `If this follows a merge, ${POINTER}`;
/** A file holding conflict markers, which a merge certainly left. */
export const TAKE_ONE_SIDE = `take one side of the merge: ${POINTER}`;
/** `i18n/en.json` holding conflict markers: the recovery keeps the merged English, so it is resolved first. */
export const RESOLVE_ENGLISH = `resolve the conflict in ${EN_FILE} by hand, keeping both sides' keys, then ${POINTER}`;

/**
 * The recovery as one trailing entry, naming each side by what git calls it before and after the merge commit. It
 * reads on its own, so a consumer that lists entries one by one (gco-doctor, `--json`) needs nothing else. `git restore`
 * refuses an unmerged path the side does not have, as a modify/delete conflict leaves a catalog, so the recorded paths
 * in `unmerged` are staged first.
 */
export function mergeRecovery(files: readonly string[], unmerged: readonly string[] = []): Problem {
  const paths = [LOCK_FILE, ...[...new Set(files)].filter((file) => file !== LOCK_FILE).sort()];
  const add = [...new Set(unmerged)].filter((file) => paths.includes(file)).sort();
  const stage = add.length === 0 ? '' : `git add -- ${add.join(' ')} && `;
  return {
    file: LOCK_FILE,
    kind: 'merge-recovery',
    problem:
      'merge recovery, for each refusal above that follows a merge: take every file the lock records from one side, ' +
      'keeping the merged i18n/en.json.',
    fix:
      `run ${stage}git restore --source=<side> --staged --worktree -- ${paths.join(' ')}, then gco-i18n sync and ${translateWithGoAhead()}, ` +
      'where <side> is HEAD^1 for yours or HEAD^2 for theirs once the merge is committed, HEAD or MERGE_HEAD before.',
  };
}

/**
 * The recorded paths git tracks in `root`'s index, unmerged ones included. `git restore --source=<side>` refuses the
 * whole command for a path in neither the side nor the index, an untracked worktree file included, and removes a path
 * in the index that the side lacks, an unmerged one once staged. A merge, committed or not, puts every file either side has in the index, so no
 * path a side needs is left out. Outside a git repository the paths are returned as recorded.
 */
export function tracked(root: string, files: readonly string[]): string[] {
  if (files.length === 0) return [];
  let out: string;
  try {
    out = execFileSync('git', ['-C', root, 'ls-files', '-z', '--cached', '--', ...files], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      maxBuffer: 64 * 1024 * 1024,
    });
  } catch {
    return [...files];
  }
  const indexed = new Set(out.split('\0'));
  return files.filter((file) => indexed.has(file));
}

/** Which of `files` are unmerged in `root`'s index; none outside a git repository. */
export function unmergedPaths(root: string, files: readonly string[]): string[] {
  if (files.length === 0) return [];
  let out: string;
  try {
    out = execFileSync('git', ['-C', root, 'ls-files', '-z', '--unmerged', '--', ...files], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      maxBuffer: 64 * 1024 * 1024,
    });
  } catch {
    return [];
  }
  // Each entry is `<mode> <object> <stage>\t<path>`, one per stage.
  const unmerged = new Set(out.split('\0').map((entry) => entry.slice(entry.indexOf('\t') + 1)));
  return files.filter((file) => unmerged.has(file));
}

/** `problems` with the recovery appended once when any of them points at it. */
export function withRecovery(problems: readonly Problem[], files: readonly string[], unmerged: readonly string[] = []): Problem[] {
  const pointed = problems.some((p) => p.fix.endsWith(POINTER));
  return pointed ? [...problems, mergeRecovery(files, unmerged)] : [...problems];
}
