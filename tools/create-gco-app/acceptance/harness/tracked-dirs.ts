/**
 * "Which directories under a tree are COMMITTED?" — asked of git, not of `fs`.
 *
 * `integrity.unit.test.ts`'s collision gate claims that no **committed** template
 * directory shares a name with a gitignore-derived exclusion. It used to answer
 * that by walking the working tree, which answers a different question: a
 * gitignored `templates/components/frontend/node_modules/.vite/` — the residue
 * of running a template-level test by hand — reddened the gate with a message
 * describing a template defect that does not exist.
 *
 * The claim is about the index, so the index is what gets read. A directory is
 * "tracked" here iff at least one tracked file lives under it, which is the only
 * sense git has of a directory existing at all.
 */

import { execFile } from 'node:child_process';
import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

import { EXCLUDED_DIR_NAMES } from './integrity.js';

const execFileAsync = promisify(execFile);

/** Playwright's VRT baseline directories, excluded by suffix rather than name. */
const SNAPSHOT_DIR_SUFFIX = '-snapshots';

/**
 * Every directory under `root` that holds at least one tracked file, as
 * `root`-relative POSIX paths (ancestors included, `root` itself excluded).
 *
 * Throws when git reports nothing. An empty set is indistinguishable from "no
 * directory collides" at every call site, so a detached checkout, a missing
 * `git`, or a mistyped root would make every consumer pass forever — the same
 * absence-of-evidence-as-evidence-of-absence failure `emptyDigestError` exists
 * to close one layer up.
 */
export async function listTrackedDirs(root: string): Promise<ReadonlySet<string>> {
  let stdout: string;
  try {
    const run = execFileAsync('git', ['-C', root, 'ls-files', '-z', '--', '.'], {
      maxBuffer: 64 * 1024 * 1024,
    });
    // `execFile` ignores a `stdio` option and leaves stdin an open pipe, so end it:
    // anything that reads stdin sees EOF instead of hanging (gco-devkit#1272).
    run.child.stdin?.end();
    ({ stdout } = await run);
  } catch (err) {
    throw new Error(
      `[integrity] could not list tracked files under ${root}: ` +
        `${(err as Error).message}. Without them, "is this directory committed?" ` +
        `cannot be answered and every caller would pass vacuously.`,
    );
  }

  const dirs = new Set<string>();
  for (const rel of stdout.split('\0')) {
    if (rel.length === 0) continue;
    // `git ls-files -C <root>` already prints paths relative to <root>; normalise
    // separators so the set is comparable with a POSIX-joined walk on any host.
    const posix = rel.split(path.sep).join('/');
    const segments = posix.split('/');
    for (let i = 1; i < segments.length; i++) {
      dirs.add(segments.slice(0, i).join('/'));
    }
  }

  if (dirs.size === 0) {
    throw new Error(
      `[integrity] git reported ZERO tracked files under ${root}. Every ` +
        `"is this directory committed?" question would answer no, so any gate ` +
        `built on this set would pass without measuring anything.`,
    );
  }
  return dirs;
}

/**
 * Every COMMITTED directory under `root` whose basename collides with a
 * category-1 integrity exclusion (`EXCLUDED_DIR_NAMES`, or the `-snapshots`
 * suffix) — the directories whose contents would silently go unprotected in
 * every shared scaffold.
 *
 * `tracked` is injected rather than read here so the two directions this gate
 * has to hold — untracked residue is ignored, a committed collision is still
 * reported — are provable against a fixture instead of against whatever happens
 * to be on disk. An untracked directory is skipped whole: nothing committed can
 * live beneath one, so descending would only cost time.
 */
export async function findCommittedExclusionCollisions(
  root: string,
  tracked: ReadonlySet<string>,
): Promise<string[]> {
  const collisions: string[] = [];

  async function walk(dir: string): Promise<void> {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const abs = path.join(dir, entry.name);
      const rel = path.relative(root, abs).split(path.sep).join('/');
      if (!tracked.has(rel)) continue;
      if (EXCLUDED_DIR_NAMES.has(entry.name) || entry.name.endsWith(SNAPSHOT_DIR_SUFFIX)) {
        collisions.push(rel);
      } else {
        await walk(abs);
      }
    }
  }

  await walk(root);
  return collisions.sort();
}
