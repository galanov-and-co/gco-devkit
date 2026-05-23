/**
 * Filesystem isolation & cleanup for the acceptance suite (execution plan §6.8).
 *
 * Guarantees:
 *  - one temp dir per scenario (NOT the shared `.scaffolded-dev-app/`);
 *  - one fresh COPY per Phase-3 mutation;
 *  - cleanup on success AND failure.
 *
 * All temp dirs live under a single suite-scoped root so a crashed run leaves
 * exactly one prunable directory. Tests should funnel every directory they
 * create through `makeScenarioDir` / `copyScaffold` so cleanup is centralized.
 */

import { cp, mkdir, mkdtemp, readdir, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

/** Suite-scoped root for every acceptance temp dir created this process. */
let suiteRoot: string | undefined;

/** Tracks every directory handed out, so `cleanupAll` can remove them. */
const tracked = new Set<string>();

/**
 * Lazily create (once) the suite-scoped temp root.
 *
 * The path is REALPATH-resolved: on macOS `os.tmpdir()` returns a path under
 * the `/var` (and `/tmp`) symlinks (`/var/folders/...` → `/private/var/...`).
 * Phase 1's `useLocalDeps` writes `pnpm.overrides` as `link:` paths RELATIVE to
 * the project dir; pnpm later resolves those links against the project's REAL
 * path. If the suite root keeps the symlinked form, every `link:` resolves one
 * directory off and the T2 install silently falls back to the published
 * `@galanov-and-co/*` packages instead of THIS checkout — defeating the whole
 * suite. Resolving the root up front keeps every derived path canonical.
 */
async function ensureSuiteRoot(): Promise<string> {
  if (suiteRoot === undefined) {
    const created = await mkdtemp(path.join(tmpdir(), 'cga-acceptance-'));
    suiteRoot = await realpath(created);
  }
  return suiteRoot;
}

/**
 * Create an isolated, empty temp directory for a scenario's Phase-1 output.
 * The returned path is `<suiteRoot>/<slug>-<rand>` and is NOT pre-created as a
 * project — `createProject()` itself does `mkdir`.
 *
 * Returns the *parent* dir; callers join the project name onto it (mirroring
 * the real CLI, which creates `<cwd>/<projectName>`). Use `projectDirFor` to
 * get the project path itself.
 */
export async function makeScenarioDir(slug: string): Promise<string> {
  const root = await ensureSuiteRoot();
  const dir = await mkdtemp(path.join(root, `${slug}-`));
  tracked.add(dir);
  return dir;
}

/**
 * The project directory inside a scenario temp dir. `createProject()` requires
 * its `targetDir` to not exist (or be empty), so we point it at a child path.
 */
export function projectDirFor(scenarioDir: string, projectName: string): string {
  return path.join(scenarioDir, projectName);
}

/**
 * Sanitize a caller-supplied copy label into a filesystem-AND-PATH-safe token.
 *
 * The label becomes part of a temp directory NAME, and pnpm refuses to expose
 * `node_modules/.bin` on `PATH` when a path component contains the path-list
 * delimiter `:` ("contains the path delimiter character (:)") — which silently
 * makes `tsc` / `d1-migrate` / etc. unrunnable in a Phase-3 copy. Per-check
 * `CheckSpec.id`s are naturally colon-separated (`scenario:worker:lint:tsc`),
 * so any `:` (and other shell/path-hostile characters) is collapsed to `-`.
 */
function sanitizeLabel(label: string): string {
  return label.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'copy';
}

/**
 * Make a throwaway COPY of an existing generated scaffold — the unit of
 * Phase-3 mutation isolation. The copy lives alongside its source under the
 * suite root and is tracked for cleanup.
 *
 * `node_modules` is copied too (so a copied + installed scaffold stays
 * runnable); pass `excludeNodeModules` to skip it when the copy will be
 * re-installed or only structurally inspected.
 */
export async function copyScaffold(
  sourceProjectDir: string,
  opts: { label?: string; excludeNodeModules?: boolean } = {},
): Promise<string> {
  const root = await ensureSuiteRoot();
  const label = sanitizeLabel(opts.label ?? 'copy');
  const destParent = await mkdtemp(path.join(root, `${label}-`));
  tracked.add(destParent);
  const dest = path.join(destParent, path.basename(sourceProjectDir));
  await cp(sourceProjectDir, dest, {
    recursive: true,
    filter: opts.excludeNodeModules
      ? (src) => path.basename(src) !== 'node_modules'
      : undefined,
  });
  return dest;
}

/**
 * Phase-3 helper: copy a scaffold, hand it to a mutator, run a single check,
 * then discard the copy whether the check passed or threw. The callback's
 * return value is propagated to the caller.
 *
 *   const exit = await withMutatedCopy(projectDir, async (copy) => {
 *     await breakTypecheck(copy);            // apply the known violation
 *     return runCheck(copy, 'lint:tsc');     // run only the owning check
 *   });
 *   expect(exit.exitCode).not.toBe(0);
 */
export async function withMutatedCopy<T>(
  sourceProjectDir: string,
  body: (copyDir: string) => Promise<T>,
  opts: { label?: string; excludeNodeModules?: boolean } = {},
): Promise<T> {
  const copy = await copyScaffold(sourceProjectDir, opts);
  try {
    return await body(copy);
  } finally {
    // The copy lives one level below the tracked parent; remove the parent.
    await rm(path.dirname(copy), { recursive: true, force: true });
    tracked.delete(path.dirname(copy));
  }
}

/** Remove a single tracked directory (success-path cleanup for a scenario). */
export async function cleanupDir(dir: string): Promise<void> {
  await rm(dir, { recursive: true, force: true });
  tracked.delete(dir);
}

/**
 * Remove every tracked temp dir and the suite root. Call from a global
 * `afterAll` (see `acceptance/harness/setup.ts`) so a failed/aborted run
 * still cleans up.
 */
export async function cleanupAll(): Promise<void> {
  for (const dir of tracked) {
    await rm(dir, { recursive: true, force: true });
  }
  tracked.clear();
  if (suiteRoot) {
    await rm(suiteRoot, { recursive: true, force: true });
    suiteRoot = undefined;
  }
}

/** Ensure a directory exists (thin wrapper for tests that need a scratch dir). */
export async function ensureDir(dir: string): Promise<void> {
  await mkdir(dir, { recursive: true });
}

/**
 * Recursively list every FILE under `root`, returned as `root`-relative POSIX
 * paths (forward slashes), sorted. `.git` and `node_modules` are skipped — a
 * structural T1 scaffold has neither, but skipping them keeps the helper safe
 * for a copied/installed scaffold too.
 *
 * This is the file inventory the §6.5 lefthook glob check matches each hook
 * `glob:` against — a glob matching zero of these paths is a bug.
 */
export async function listScaffoldFiles(root: string): Promise<string[]> {
  const out: string[] = [];
  async function walk(absDir: string, relDir: string): Promise<void> {
    let entries;
    try {
      entries = await readdir(absDir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name === '.git' || entry.name === 'node_modules') continue;
      const rel = relDir ? `${relDir}/${entry.name}` : entry.name;
      const abs = path.join(absDir, entry.name);
      if (entry.isDirectory()) {
        await walk(abs, rel);
      } else {
        out.push(rel);
      }
    }
  }
  await walk(root, '');
  return out.sort();
}
