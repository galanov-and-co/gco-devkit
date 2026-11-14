/**
 * build (install + typecheck) helpers — the §6.4 "did real work" denominators
 * for typecheck / build checks (execution plan §6.2, §6.3, §6.4).
 *
 * A typecheck that exits 0 having compiled NOTHING is a false pass. `tsc
 * --noEmit` and `go build` leave nothing behind to inspect for the pure
 * typecheck variants, so the no-op proof there is "the workspace genuinely has
 * source files to compile". For the emitting variants (d1 `build` → `tsc`
 * writing `dist/`), the proof is "the expected build output was produced".
 *
 * These helpers make both kinds of proof concrete and reusable across the build
 * test files.
 */

import { readdir, stat } from 'node:fs/promises';
import path from 'node:path';

/** Directory names never counted as project source. */
const PRUNE_DIRS = new Set([
  'node_modules',
  '.git',
  'dist',
  '.astro',
  '.wrangler',
  'bin',
  'coverage',
]);

/**
 * Recursively count files under `dir` whose name ends with one of `exts`
 * (include the dot, e.g. `.ts`). Build-output / dependency directories
 * (`node_modules`, `dist`, `.astro`, …) are pruned so the count reflects
 * genuine hand-written (or scaffolded) SOURCE — the §6.4 "did real work"
 * denominator for a `tsc --noEmit` / `go build` check.
 *
 * Returns 0 for a missing directory (the caller asserts > 0).
 */
export async function countSourceFiles(
  dir: string,
  exts: readonly string[],
): Promise<number> {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return 0;
  }
  let count = 0;
  for (const entry of entries) {
    if (entry.isDirectory()) {
      if (PRUNE_DIRS.has(entry.name)) continue;
      count += await countSourceFiles(path.join(dir, entry.name), exts);
    } else if (exts.some((ext) => entry.name.endsWith(ext))) {
      count += 1;
    }
  }
  return count;
}

/** Count `.ts` / `.tsx` / `.astro` source files under a workspace directory. */
export function countTsSources(dir: string): Promise<number> {
  return countSourceFiles(dir, ['.ts', '.tsx', '.astro']);
}

/** Count `.go` source files under a Go component directory. */
export function countGoSources(dir: string): Promise<number> {
  return countSourceFiles(dir, ['.go']);
}

/**
 * Count regular files under `dir` (recursively). Used to prove a `tsc` build
 * emitted artifacts into `dist/` — `dist/` is NOT pruned here because it is the
 * very thing being measured. Returns 0 for a missing directory.
 */
export async function countFilesUnder(dir: string): Promise<number> {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return 0;
  }
  let count = 0;
  for (const entry of entries) {
    if (entry.isDirectory()) {
      count += await countFilesUnder(path.join(dir, entry.name));
    } else {
      count += 1;
    }
  }
  return count;
}

/** True when `p` is an existing file. */
export async function isFile(p: string): Promise<boolean> {
  try {
    return (await stat(p)).isFile();
  } catch {
    return false;
  }
}

/** True when `p` is an existing directory. */
export async function isDirectory(p: string): Promise<boolean> {
  try {
    return (await stat(p)).isDirectory();
  } catch {
    return false;
  }
}
