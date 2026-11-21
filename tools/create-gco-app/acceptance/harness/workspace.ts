/**
 * Filesystem isolation & cleanup for the acceptance suite (execution plan §6.8).
 *
 * Guarantees:
 *  - one temp dir per scenario (NOT the shared `.scaffolded-dev-app/`);
 *  - one fresh COPY per negative mutation, resolving its OWN `node_modules`
 *    rather than the source's (see `copyScaffold` on why that needs saying);
 *  - cleanup on success AND failure.
 *
 * All temp dirs live under a single suite-scoped root so a crashed run leaves
 * exactly one prunable directory. The root's base is `suite-base.ts`'s
 * (gco-devkit#536).
 * Tests should funnel every directory they create through `makeScenarioDir` /
 * `copyScaffold` so cleanup is centralized.
 *
 * COPY COST is the suite's dominant term: a full-multi-stack scaffold is
 * ~172k entries / 1.8 GB and ~102 copies are taken per complete run, so the
 * mechanism — not the number of copies — is what this module optimizes. See
 * `copyScaffold`'s copy ladder below.
 */

import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { lstatSync } from 'node:fs';
import {
  cp,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readlink,
  realpath,
  rename,
  rm,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises';
import path from 'node:path';
import {
  isStaleSuiteRoot,
  processIsAlive,
  processStartedAtMs,
  type SuiteBase,
  suiteBase,
  suiteRootPrefix,
} from './suite-base.js';

/** Suite-scoped root for every acceptance temp dir created this process. */
let suiteRootPromise: Promise<string> | undefined;

/** Tracks every directory handed out, so `cleanupAll` can remove them. */
const tracked = new Set<string>();

// ─── Copy methods ──────────────────────────────────────────────────────────────

/**
 * The copy mechanisms `copyScaffold` can use, fastest first.
 *
 *  - `clonefile`: directory `clonefile(2)` — ONE syscall, no tree walk (~4 s for the
 *     full-multi-stack scaffold). darwin + APFS only.
 *  - `reflink`: the platform `cp` with per-file reflinks (~52 s). Only where the
 *     filesystem clones: APFS, or btrfs/XFS on linux. ext4 has no reflink, so it
 *     copies with the `copy` method.
 *  - `copy`: `fs.cp({recursive})` (~72 s) — the correctness floor. Always attempted
 *     last, and the only method that can apply a `filter`.
 */
export type CopyMethod = 'clonefile' | 'reflink' | 'copy';

const ALL_METHODS: readonly CopyMethod[] = ['clonefile', 'reflink', 'copy'];

/**
 * Pin a single method. **Strict**: the ladder is disabled and a failure at the
 * pinned method is a hard error, never a demotion — a pinned reflink run that
 * hiccupped into the `copy` method would go green having never exercised the `reflink` method.
 */
export const COPY_METHOD_ENV = 'GCO_COPY_METHOD';

/**
 * Inject a failure at one method with the ladder ACTIVE, to prove demotion. The
 * failure is raised AFTER the mechanism ran, so the next method faces a populated
 * destination — the case that silently nests.
 *
 * Never combined with {@link COPY_METHOD_ENV}: pinning proves a method works, fault
 * injection proves demotion works.
 */
export const COPY_METHOD_FAIL_ENV = 'GCO_COPY_METHOD_FAIL';

/**
 * The method `global-setup.ts` probed once in the main process, handed to the
 * worker forks. `pool: 'forks'` starts one process per test FILE, so an
 * unshared probe would run once per file rather than once per run.
 */
export const COPY_METHOD_PROBED_ENV = 'GCO_COPY_METHOD_PROBED';

/**
 * Ceiling for a shell method. `workspace.ts` deliberately does not import
 * `runCommand` (whose default would apply), so without this a hung `cp` would
 * burn the acceptance config's 15-minute `testTimeout` instead of demoting.
 *
 * 3 minutes, not 10: the budget has to leave room for the WHOLE ladder to hang
 * and still demote inside one `testTimeout`. The clonefile and reflink methods both shell out, so
 * a 10-minute ceiling covers one hung method and blows the 15-minute limit on
 * two. Against the measured costs (the `clonefile` method ~0.4 s and the `reflink` method ~5 s per 38.7k
 * entries — so ~2 s and ~22 s extrapolated to the 172k-entry scaffold) 3
 * minutes is ~8× the slowest observed shell method, and 2 × 3 min still fits.
 *
 * Sized for a clone, so it holds only while both shell methods clone: the reflink
 * method's `--reflink=always` (see {@link reflinkCpArgs}) is what keeps a byte copy
 * out from under it. The `copy` method runs in-process with no ceiling of its own;
 * its bound is the test's timeout, which {@link SCAFFOLD_COPY_ALLOWANCE_MS} sizes
 * from the measured worst byte copy.
 */
const SHELL_METHOD_TIMEOUT_MS = 3 * 60_000;

/**
 * `clonefile(2)` via `python3` + `ctypes`. Node exposes no directory-clonefile
 * binding and `fs.constants.COPYFILE_FICLONE` is a PER-FILE flag — passing it
 * to `fs.cp({recursive: true})` still walks all 172k entries, making it the `reflink` method
 * at best. A native addon would mean node-gyp, prebuilds and a checked-in
 * binary in a scaffolder repo; `python3` ships with the Xcode Command Line
 * Tools this toolchain already requires for Go and React Native.
 *
 * Four properties are load-bearing, because the naive one-liner EXITS 0 ON
 * FAILURE and would report success for a missing destination:
 *
 *  1. `use_errno=True` — without it the errno read is meaningless.
 *  2. explicit `argtypes` / `restype` — ctypes otherwise truncates pointers.
 *  3. errno to stderr and `sys.exit(1)` when `rc != 0`.
 *  4. paths passed as ARGV (see the `spawn` call), never interpolated into the
 *     script body — argv survives spaces and quotes in paths.
 *
 * `libc.clonefile` raises `AttributeError` on linux, which is a non-zero exit
 * with stderr — i.e. an ordinary clonefile failure that demotes.
 */
const CLONEFILE_PY = `
import ctypes, os, sys
libc = ctypes.CDLL(None, use_errno=True)
clonefile = libc.clonefile
clonefile.argtypes = [ctypes.c_char_p, ctypes.c_char_p, ctypes.c_uint32]
clonefile.restype = ctypes.c_int
rc = clonefile(sys.argv[1].encode(), sys.argv[2].encode(), 0)
if rc != 0:
    err = ctypes.get_errno()
    sys.stderr.write('clonefile failed: errno %d (%s)\\n' % (err, os.strerror(err)))
    sys.exit(1)
`;

/** What one method attempt needs to know. */
interface CopyAttempt {
  readonly source: string;
  readonly dest: string;
  /** copy only — shell `cp` and `clonefile(2)` have no filter equivalent. */
  readonly filter?: (src: string) => boolean;
  /** The read set `filter` was built from; verification checks the copy against it. */
  readonly reads?: ReadSet;
}

/** A symlink sampled from the source and re-checked in every copy. */
interface SymlinkSample {
  /** Project-relative POSIX path. */
  readonly rel: string;
  /** The link TEXT — copying it verbatim is invariant 2. */
  readonly text: string;
}

/** The enumerated post-copy verification set (see `verifyCopy`). */
export interface CopySamples {
  /** Sorted top-level entry names the copy must reproduce exactly. */
  readonly topLevel: string[];
  readonly symlinks: SymlinkSample[];
  /** Project-relative path of a `node_modules/.bin/*` entry with exec bits. */
  readonly executable?: string;
  /**
   * A read-set copy only: the project-relative paths its read set matched in the
   * source. Each must exist in the copy and resolve, symlinks followed, and so
   * must every symlink inside a matched directory. A filter that dropped a
   * declared path, or a link whose target the read set left out, fails the copy
   * rather than the check that later reads it.
   */
  readonly required?: readonly string[];
}

interface Demotion {
  readonly from: CopyMethod;
  readonly to: CopyMethod;
  /**
   * Top-level entries the failed method had already written when it was
   * abandoned. `> 0` is what makes a demotion proof about NESTING rather than
   * merely about falling through.
   */
  readonly destEntriesAtFailure: number;
  readonly reason: string;
}

/**
 * Observed copy/teardown accounting for THIS process. `pool: 'forks'` gives
 * each test file its own process, so a run's total is the sum across forks —
 * which is how the "~102 copies per run" figure is observed rather than
 * asserted from source reading.
 */
export interface CopyStats {
  readonly copies: number;
  readonly byMethod: Record<CopyMethod, number>;
  readonly demotions: number;
  readonly copyMs: number;
  readonly trashed: number;
  readonly trashMs: number;
  readonly reaped: number;
  readonly reapFailures: number;
  readonly reapMs: number;
  readonly pendingReaps: number;
  readonly lastDemotion?: Demotion;
}

const stats = {
  copies: 0,
  byMethod: { clonefile: 0, reflink: 0, copy: 0 } as Record<CopyMethod, number>,
  demotions: 0,
  copyMs: 0,
  trashed: 0,
  trashMs: 0,
  reaped: 0,
  reapFailures: 0,
  reapMs: 0,
  lastDemotion: undefined as Demotion | undefined,
};

/** Snapshot of {@link CopyStats} — safe to diff across an operation. */
export function copyStats(): CopyStats {
  return {
    ...stats,
    byMethod: { ...stats.byMethod },
    pendingReaps: activeReaps.size + reapQueue.length,
  };
}

/**
 * Lazily create (once) the suite-scoped temp root.
 *
 * The path is REALPATH-resolved: on macOS `os.tmpdir()` returns a path under
 * the `/var` (and `/tmp`) symlinks (`/var/folders/...` → `/private/var/...`),
 * and a `TMPDIR` or home may be reached through a link of its own.
 * Phase 1's `useLocalDeps` writes `pnpm-workspace.yaml` `overrides:` entries as
 * `link:` paths RELATIVE to the project dir; pnpm later resolves those links against the project's REAL
 * path. If the suite root keeps the symlinked form, every `link:` resolves one
 * directory off and the build install silently falls back to the published
 * `@galanov-and-co/*` packages instead of THIS checkout — defeating the whole
 * suite. Resolving the root up front keeps every derived path canonical.
 *
 * The memo is the in-flight PROMISE, not the resolved value. Memoizing the
 * value leaves an `await` between the `undefined` check and the assignment, so
 * two concurrent first callers — `global-setup.ts` builds both shared scaffolds
 * under one `Promise.all` — each create a root and one is orphaned in the
 * base. That also breaks the "no scaffold directory
 * outside the single suite root" invariant this module exists to hold.
 */
function ensureSuiteRoot(): Promise<string> {
  suiteRootPromise ??= createSuiteRoot().catch((err: unknown) => {
    // Never memoize a rejection: a transient failure to make the suite root
    // would otherwise poison every later call in the process.
    suiteRootPromise = undefined;
    throw err;
  });
  return suiteRootPromise;
}

async function createSuiteRoot(): Promise<string> {
  // The pid in the name is what tells a crashed run's root from a live one.
  const created = await mkdtemp(path.join(suiteBase().dir, suiteRootPrefix(process.pid)));
  return realpath(created);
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

// ─── Read sets ────────────────────────────────────────────────────────────────

/**
 * The paths a check reads, which is all a negative's copy needs to hold.
 *
 * Each entry is a scaffold-relative POSIX path, copied whole; `*` matches any run
 * of characters within ONE path segment (`pkg/api/*.gen.go`), and `.` alone is
 * the whole tree. The copy holds the matched paths and the directories leading
 * to them, never a file on the way. Every `node_modules`, at any depth, is left
 * out of a read-set copy, so a check that runs an installed tool cannot take one
 * (the one exception is in `read-sets.ts`): a scaffold's root `node_modules` holds
 * about 98% of its entries, and the rest is what a read set saves.
 *
 * A copy without `node_modules` relies on the suite's launcher: `pnpm exec
 * vitest` exports `pnpm_config_verify_deps_before_run=false`, so a `pnpm run`
 * inside the copy runs the script as is. Launched any other way (an IDE runner,
 * `node_modules/.bin/vitest`), pnpm 11 installs the copy first.
 *
 * A read set that omits a file its check reads makes the check fail for that
 * reason instead of the mutation's, so a negative that declares one pins its
 * finding, never only a non-zero exit. Each entry must match at least one path in
 * the source, or the copy is refused: a misspelt entry would shrink the copy
 * silently.
 */
export type ReadSet = readonly string[];

/** What `copyScaffold` and `withMutatedCopy` take besides the source. */
export interface CopyOptions {
  /** Part of the copy's directory name. */
  readonly label?: string;
  /** Copy only these paths (see {@link ReadSet}). Absent: the whole scaffold, `node_modules` included. */
  readonly reads?: ReadSet;
}

/** One read-set segment as a matcher; `*` stays inside the segment. */
function segmentMatcher(segment: string): (name: string) => boolean {
  if (!segment.includes('*')) return (name) => name === segment;
  const re = new RegExp(
    `^${segment
      .split('*')
      .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
      .join('[^/]*')}$`,
  );
  return (name) => re.test(name);
}

/** A read-set entry's segments, or a refusal naming why the entry is not one. */
function readSetSegments(entry: string): string[] {
  if (entry === '.') return [];
  const segments = entry.split('/');
  const bad = segments.find(
    (seg) => seg === '' || seg === '.' || seg === '..' || seg === 'node_modules' || seg.includes('**'),
  );
  // An absolute path starts with an empty segment, so `bad` already refuses it.
  if (bad !== undefined || entry.includes('\\')) {
    throw new Error(
      `copyScaffold: read set entry "${entry}" is not a scaffold-relative POSIX path ` +
        `(no empty, \`.\`, \`..\`, \`node_modules\` or \`**\` segment; \`.\` alone is the whole tree)`,
    );
  }
  return segments;
}

/**
 * Every source path each read-set entry matches, project-relative and sorted.
 * Throws when the read set is empty or an entry matches nothing.
 *
 * Exported for `workspace.unit.test.ts`.
 */
export async function resolveReadSet(source: string, reads: ReadSet): Promise<string[]> {
  if (reads.length === 0) {
    throw new Error('copyScaffold: an empty read set copies nothing; omit `reads` for the whole scaffold');
  }
  const matched = new Set<string>();
  for (const entry of reads) {
    let found = [''];
    for (const segment of readSetSegments(entry)) {
      const match = segmentMatcher(segment);
      const next: string[] = [];
      for (const dir of found) {
        const names = await readdir(path.join(source, dir)).catch(() => [] as string[]);
        for (const name of names) {
          if (name !== 'node_modules' && match(name)) next.push(dir ? `${dir}/${name}` : name);
        }
      }
      found = next;
    }
    if (found.length === 0) {
      throw new Error(
        `copyScaffold: read set entry "${entry}" matches nothing in ${source}. A read set ` +
          `that names a path the scaffold no longer holds would copy less than the check reads.`,
      );
    }
    for (const rel of found) matched.add(rel === '' ? '.' : rel);
  }
  return [...matched].sort();
}

/**
 * The `fs.cp` filter for a read set: a path is kept when it lies inside an
 * entry's match, or is a directory on the way to one. `node_modules` is dropped
 * by basename at any depth, the copy root included, as the filter it replaces did.
 */
function readSetFilter(source: string, reads: ReadSet): (src: string) => boolean {
  const patterns = reads.map((entry) => readSetSegments(entry).map(segmentMatcher));
  return (src) => {
    if (path.basename(src) === 'node_modules') return false;
    const rel = path.relative(source, src);
    if (rel === '') return true;
    const segments = rel.split(path.sep);
    const fits = (pattern: ((name: string) => boolean)[]): boolean =>
      pattern.every((match, i) => i >= segments.length || match(segments[i]!));
    if (patterns.some((pattern) => fits(pattern) && segments.length >= pattern.length)) {
      return true;
    }
    // On the way to a match: only a directory leads anywhere.
    return (
      patterns.some(fits) && (lstatSync(src, { throwIfNoEntry: false })?.isDirectory() ?? false)
    );
  };
}

/**
 * Sanitize a caller-supplied copy label into a filesystem-AND-PATH-safe token.
 *
 * The label becomes part of a temp directory NAME, and pnpm refuses to expose
 * `node_modules/.bin` on `PATH` when a path component contains the path-list
 * delimiter `:` ("contains the path delimiter character (:)") — which silently
 * makes `tsc` / `d1-migrate` / etc. unrunnable in a negative copy. Per-check
 * `CheckSpec.id`s are naturally colon-separated (`scenario:worker:lint:tsc`),
 * so any `:` (and other shell/path-hostile characters) is collapsed to `-`.
 */
function sanitizeLabel(label: string): string {
  return label.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'copy';
}

/**
 * Make a throwaway COPY of an existing generated scaffold — the unit of
 * negative mutation isolation. The copy lives alongside its source under the
 * suite root and is tracked for cleanup.
 *
 * By default the copy is the whole scaffold, `node_modules` included, so a
 * copied + installed scaffold stays runnable. Pass `reads` (a {@link ReadSet})
 * to copy only the paths a check reads, every `node_modules` left out. A
 * read-set copy is the COPY METHOD by construction — `filter` is an `fs.cp`
 * callback and neither `clonefile(2)` nor shell `cp` has an equivalent.
 *
 * ## Symlinks are copied, never followed
 *
 * Every method preserves link TEXT verbatim (`copy` via `verbatimSymlinks`,
 * `reflink` via macOS `cp -a` implying `-P` / explicit `-d` on linux, `clonefile` because
 * `clonefile(2)` clones a symlink as a symlink). This is LOAD-BEARING, not a
 * tidiness flag. Without it `fs.cp` resolves every RELATIVE symlink against the
 * SOURCE directory and writes it into the copy as an ABSOLUTE path — so all
 * ~7k links in a pnpm `node_modules` come out pointing back at the scaffold
 * being copied. Two things follow, both bad:
 *
 *  1. The copy is not isolated at all. It executes the SHARED scaffold's
 *     packages, so a mutation that reinstalls or relinks can reach across.
 *  2. The first `pnpm <script>` in the copy runs pnpm's dependency
 *     verification, which re-links the WORKSPACE packages' own
 *     `node_modules/` (back to the copy) but leaves the virtual store's
 *     internal links (`.pnpm/<pkg>/node_modules/*`) pointing at the source.
 *     The tree is then SPLIT: `website/<n>/node_modules/react` resolves into
 *     the copy while `.pnpm/react-dom@…/node_modules/react` resolves into the
 *     source, giving two evaluated instances of the same react version.
 *     React's SSR renderer sets its hook dispatcher on one and the island
 *     component reads it from the other, so any React island page dies at
 *     prerender with "Invalid hook call … more than one copy of React".
 *
 * Copying the link text verbatim keeps the copy's store self-consistent, which
 * is what `tar`/`cp -R`/`rsync -a` all do. It requires the copy to sit at the
 * same filesystem DEPTH as its source, because `useLocalDeps` materializes the
 * `link:`ed devkit packages as relative links that walk up to `/` and back
 * down. The copy is always `<suiteRoot>/<mkdtemp>/<projectName>`, so that holds
 * by construction — asserted below so a future layout change fails loudly
 * instead of resurrecting a silent cross-tree resolution bug.
 */
export async function copyScaffold(
  sourceProjectDir: string,
  opts: CopyOptions = {},
): Promise<string> {
  const root = await ensureSuiteRoot();
  const label = sanitizeLabel(opts.label ?? 'copy');
  // BEFORE `mkdtemp`: this throw is outside `withMutatedCopy`'s `try`, so a
  // directory created first would never be cleaned up. It is also before any
  // probe, so a rejected copy touches the suite root not at all.
  assertCopyableDepth(sourceProjectDir, root);
  // Also before `mkdtemp`, for the same reason: a read set naming a path the
  // source does not hold is refused before anything is created.
  if (opts.reads !== undefined) await resolveReadSet(sourceProjectDir, opts.reads);
  const destParent = await mkdtemp(path.join(root, `${label}-`));
  tracked.add(destParent);
  const dest = path.join(destParent, path.basename(sourceProjectDir));
  const reads = opts.reads;
  const filter = reads === undefined ? undefined : readSetFilter(sourceProjectDir, reads);

  const started = Date.now();
  const method = await runCopy({
    source: sourceProjectDir,
    dest,
    ...(filter === undefined ? {} : { filter, reads }),
  });
  stats.copyMs += Date.now() - started;
  stats.copies += 1;
  stats.byMethod[method] += 1;
  return dest;
}

/**
 * Run the copy ladder into `dest` and return the method that produced it.
 *
 * Two rules make the ladder safe rather than merely fast:
 *
 *  - **Every attempt is PRECEDED by `rm(dest)`, and every failure FOLLOWED by
 *    the same `rm`.** This is the one place the design can silently produce a
 *    WRONG TREE rather than a loud failure: `cp -ac SRC DEST` where `DEST`
 *    exists creates `DEST/basename(SRC)` and exits 0, and `fs.cp` defaults
 *    `force: true` and MERGES into a populated destination. Only `clonefile(2)`
 *    refuses (`EEXIST`). A clonefile failure partway followed by a reflink retry
 *    would therefore yield a copy whose real project root is one level deeper —
 *    every relative escaping symlink dangles, and `assertCopyableDepth` cannot
 *    catch it because it validates the SOURCE depth, not the result.
 *  - **Every method is verified, never trusted** (see `verifyCopy`).
 */
async function runCopy(spec: CopyAttempt): Promise<CopyMethod> {
  const pinned = parseCopyMethod(process.env[COPY_METHOD_ENV], COPY_METHOD_ENV);
  const injected = parseCopyMethod(process.env[COPY_METHOD_FAIL_ENV], COPY_METHOD_FAIL_ENV);
  if (pinned !== undefined && injected !== undefined) {
    throw new Error(
      `${COPY_METHOD_ENV} and ${COPY_METHOD_FAIL_ENV} are never combined: pinning ` +
        `proves a method WORKS (strict, no demotion), fault injection proves ` +
        `DEMOTION works (ladder active). Unset one.`,
    );
  }

  const ladder = await ladderFor(spec, pinned);
  const samples = await collectCopySamples(spec.source, spec.reads);

  let lastError: Error | undefined;
  for (const [i, method] of ladder.entries()) {
    await rm(spec.dest, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    try {
      await attemptMethod(method, spec);
      if (injected === method) {
        throw new Error(
          `${COPY_METHOD_FAIL_ENV}=${method}: injected failure AFTER the mechanism ` +
            `ran, so the next method faces a populated destination`,
        );
      }
      await verifyCopy(spec.dest, samples);
      return method;
    } catch (err) {
      lastError = err as Error;
      const destEntriesAtFailure = await topLevelCount(spec.dest);
      await rm(spec.dest, {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 200,
      }).catch(() => undefined);

      if (pinned !== undefined) {
        // Name the PIN and the method that actually RAN separately. They differ
        // for a filtered copy (`ladderFor` forces the `copy` method whatever the pin
        // says), and step 2.8 has to tell a flake from a regression by reading
        // this line — a message that echoes only the running method points at the
        // wrong knob.
        const ran = method === pinned ? '' : ` (the pin does not apply to this copy)`;
        throw new Error(
          `copyScaffold: ${COPY_METHOD_ENV}=${pinned} pinned; method ${method} ran and ` +
            `failed${ran}. A pin is STRICT — it never demotes, or a pinned run ` +
            `would go green having exercised a different method.\n  ` +
            `${lastError.message}` +
            copyFloorHint(method, lastError),
        );
      }
      const next = ladder[i + 1];
      if (next === undefined) break;
      stats.demotions += 1;
      stats.lastDemotion = {
        from: method,
        to: next,
        destEntriesAtFailure,
        reason: firstLine(lastError.message),
      };
      console.log(
        `[workspace] copy method ${method} → ${next} (demoted, ` +
          `${destEntriesAtFailure} top-level entries discarded): ` +
          firstLine(lastError.message),
      );
    }
  }
  throw new Error(
    `copyScaffold: every method in the ladder [${ladder.join(', ')}] failed.\n  ` +
      `${lastError?.message ?? 'no error recorded'}` +
      copyFloorHint('copy', lastError),
  );
}

/** Warn once per process rather than once per filtered copy. */
let warnedFilteredPin = false;

/** The methods to attempt, in order, for one copy. */
async function ladderFor(
  spec: CopyAttempt,
  pinned: CopyMethod | undefined,
): Promise<CopyMethod[]> {
  if (spec.filter !== undefined) {
    // Not a demotion and not a failure: a filter is structurally impossible on
    // the shell and clonefile methods, so say so loudly rather than letting a
    // pinned run look like it exercised clonefile or reflink.
    if (pinned !== undefined && pinned !== 'copy' && !warnedFilteredPin) {
      warnedFilteredPin = true;
      console.log(
        `[workspace] filtered copy forced to method copy (${COPY_METHOD_ENV}=${pinned} ` +
          `does not apply: \`filter\` is an \`fs.cp\` callback with no ` +
          `clonefile/\`cp\` equivalent)`,
      );
    }
    return ['copy'];
  }
  if (pinned !== undefined) return [pinned];
  const best = await resolveCopyMethod();
  return ALL_METHODS.slice(ALL_METHODS.indexOf(best));
}

/**
 * What the shell methods run on: the platform that picks the `reflink` method's `cp`
 * arguments, and the `cp` binary. The process's own outside tests; `workspace.unit.test.ts`
 * passes a GNU `cp` stand-in to probe a filesystem the test host does not have.
 */
export interface CopyHost {
  readonly platform: NodeJS.Platform;
  readonly cp: string;
}

const PROCESS_HOST: CopyHost = { platform: process.platform, cp: 'cp' };

/**
 * The `reflink` method's `cp` arguments.
 *
 * darwin: `-a` implies `-pPR`, so symlinks are preserved, and `-c` asks for
 * per-file clonefile.
 *
 * linux: `--reflink=always`, never `auto`. `auto` exits 0 when the filesystem
 * cannot clone and makes a full byte copy instead, so on ext4 (the CI fleet's
 * only disk) the probe passed and every `reflink` copy was a 2.5 GB write under
 * a ceiling sized for a clone. `always` fails on the first file it cannot clone
 * (`Operation not supported`), so the probe drops the method and the host copies
 * with the `copy` method from the start. Not bare GNU `-a` (= `-dR --preserve=all`),
 * which also implies `--preserve=links` (preserving intra-tree hard links that
 * neither macOS `cp -R` nor `fs.cp` reproduces, giving the Linux copy aliasing
 * the other methods lack) and `--preserve=ownership` (which exits non-zero on
 * files you do not own as non-root — a spurious demotion).
 */
export function reflinkCpArgs(platform: NodeJS.Platform, source: string, dest: string): string[] {
  return platform === 'darwin'
    ? ['-ac', source, dest]
    : ['--reflink=always', '-R', '-d', '--preserve=mode,timestamps', source, dest];
}

/** Run one method's mechanism. Throws on any failure; never verifies. */
async function attemptMethod(
  method: CopyMethod,
  spec: CopyAttempt,
  host: CopyHost = PROCESS_HOST,
): Promise<void> {
  if (method === 'clonefile') {
    // Paths as ARGV, never interpolated into the script body.
    const result = await runMethodCommand('python3', [
      '-c',
      CLONEFILE_PY,
      spec.source,
      spec.dest,
    ]);
    // Non-empty stderr counts as failure on its own: a `ctypes` warning means
    // the FFI path is not the one this method was verified against. The `reflink` method
    // applies the identical rule, for the identical reason — see there for why
    // a false demotion is the cheap side of this trade.
    if (result.exitCode !== 0 || result.stderr.trim() !== '') {
      throw new Error(
        `method clonefile (clonefile(2) via python3) failed: exit ${result.exitCode}` +
          `${result.timedOut ? ' (timed out)' : ''}` +
          `${result.exitCode === 0 ? ' but wrote to stderr' : ''} ` +
          result.stderr.trim(),
      );
    }
    return;
  }
  if (method === 'reflink') {
    // MEASURED, and it contradicts the design doc: `cp -ac` does NOT copy a
    // unix SOCKET. It prints "<path> is a socket (not copied)" to stderr,
    // SKIPS it, and still exits 0 — at any depth. (FIFOs it does copy.) So a
    // stray dev-server socket makes the `reflink` method produce a silently INCOMPLETE tree,
    // which is the exact "wrong tree rather than a loud failure" class this
    // ladder is built to refuse. `verifyCopy` catches it only when the socket
    // sits at the TOP LEVEL; a nested one is not caught, because verification
    // deliberately does not walk. Recorded here so the gap is known rather
    // than discovered.
    const args = reflinkCpArgs(host.platform, spec.source, spec.dest);
    const result = await runMethodCommand(host.cp, args);
    // NON-EMPTY STDERR IS A FAILURE, exit code notwithstanding — the same rule
    // the `clonefile` method applies. `cp -ac` skips a unix socket at ANY depth, says so on
    // stderr, and exits 0, so an exit-code-only check accepts a tree that is
    // silently missing entries. Verification cannot recover it either: it
    // compares TOP-LEVEL names, and the dropped entry is usually nested.
    //
    // The asymmetry is deliberate. A false demotion costs performance and is
    // LOGGED; a false accept is a silently wrong tree, which is the one outcome
    // this ladder exists to refuse. It is the same trade the destination-`rm`
    // rule already makes.
    //
    // Consequence, stated rather than left to be discovered: on a clonefile-capable
    // host a socket-bearing tree still copies fine, because `clonefile(2)`
    // clones sockets. On a reflink-only host (linux, CI) it becomes a HARD ERROR
    // — the `copy` method throws `ERR_FS_CP_SOCKET` and the ladder exhausts. That is
    // correct and consistent with what the `copy` method already does: a socket failure is
    // a property of the TREE, not of the method. Loud beats wrong.
    if (result.exitCode !== 0 || result.stderr.trim() !== '') {
      throw new Error(
        `method reflink (cp ${args.slice(0, -2).join(' ')}) failed: exit ` +
          `${result.exitCode}${result.timedOut ? ' (timed out)' : ''}` +
          `${result.exitCode === 0 ? ' but wrote to stderr' : ''} ` +
          result.stderr.trim(),
      );
    }
    return;
  }
  // `preserveTimestamps: true` is method PARITY, not a nicety: `fs.cp` otherwise
  // resets mtime to "now" while the clonefile and reflink methods preserve it, so mtime-sensitive
  // tooling (eslint's default `metadata` cache strategy, `make`, and
  // `readNewestPageWeightReport`, which SELECTS BY mtime) would run under two
  // different semantics depending on the host's method.
  await cp(spec.source, spec.dest, {
    recursive: true,
    verbatimSymlinks: true,
    preserveTimestamps: true,
    filter: spec.filter,
  });
}

/**
 * `fs.cp` THROWS on a tree containing a FIFO or a socket. `clonefile(2)` clones
 * both; `cp -ac` copies a FIFO but silently skips a socket (see `attemptMethod`).
 * So a stray dev-server socket left in a component directory makes a PINNED
 * copy run fail while the `clonefile` method passes — and the `copy` method is the floor, with nothing
 * to demote to. That is a property of the TREE, not of the method, and must not
 * be read as "the `copy` method is broken".
 */
function copyFloorHint(method: CopyMethod, err: unknown): string {
  if (method !== 'copy') return '';
  const code =
    typeof err === 'object' && err !== null && 'code' in err ? err.code : undefined;
  if (code !== 'ERR_FS_CP_SOCKET' && code !== 'ERR_FS_CP_FIFO_PIPE') return '';
  return (
    `\n  NOTE: ${code} is a property of the SOURCE TREE, not of method copy — ` +
    `\`fs.cp\` refuses sockets and FIFOs, while \`clonefile(2)\` clones both ` +
    `and \`cp -ac\` copies a FIFO (it silently SKIPS a socket). Remove the ` +
    `socket/FIFO from the source; do not read this as "method copy is broken".`
  );
}

interface MethodCommandResult {
  readonly exitCode: number;
  readonly stderr: string;
  readonly timedOut: boolean;
}

/**
 * Spawn a copy mechanism. Never rejects — a spawn error (no `python3`, no `cp`)
 * is an ordinary method failure that demotes.
 *
 * stdout is `'ignore'`d rather than piped: neither mechanism writes any, and an
 * unread pipe is what makes Node's `'close'` wait on a process that has already
 * exited.
 *
 * ## Why this spawn site is NOT `detached`, unlike `exec.ts`
 *
 * `exec.ts` spawns `detached: true` and group-kills on timeout (step 2.7). This
 * one deliberately does neither, and the asymmetry is a decision rather than an
 * oversight:
 *
 *  - **Neither half of the 2.7 bug reaches here.** That fix addressed a HANG —
 *    `'close'` waiting on stdio an orphaned GRANDCHILD still held — and a leak.
 *    `cp` and `python3 -c` fork nothing, so there is no grandchild; stdout is
 *    `'ignore'`d, so there is no stdio to hold open.
 *  - **Sharing the worker's process group is a POSITIVE here.** A terminal
 *    Ctrl-C reaches a non-detached child directly; `detached` would insulate a
 *    multi-minute `cp` from the interrupt that is meant to stop it.
 *  - **These pids must never join `exec.ts`'s live-group set.** They are not
 *    group leaders, so `process.kill(-pid, …)` is meaningless at best and
 *    matches an unrelated group at worst.
 *
 * One residual, recorded rather than fixed: if a worker dies hard mid-copy the
 * `cp` is reparented and runs to completion. It writes only inside a suite root
 * that is, in that scenario, already orphaned — so it costs disk until the next
 * `$TMPDIR` prune, and nothing else.
 */
function runMethodCommand(cmd: string, args: string[]): Promise<MethodCommandResult> {
  return new Promise((resolve) => {
    let stderr = '';
    let timedOut = false;
    const child = spawn(cmd, args, {
      shell: false,
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, SHELL_METHOD_TIMEOUT_MS);

    child.stderr?.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf-8');
    });
    child.on('error', (err) => {
      clearTimeout(timer);
      resolve({ exitCode: 127, stderr: `${cmd}: ${err.message}`, timedOut });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ exitCode: code ?? (timedOut ? 124 : 1), stderr, timedOut });
    });
  });
}

// ─── Verification ────────────────────────────────────────────────────────────

/**
 * Collect the enumerated verification set from the SOURCE, once per copy.
 *
 * Deliberately NOT a full 172k-entry walk: that costs ~2 s and is not worth
 * paying per copy. The gap is exactly why `runCopy`'s destination-deletion rule
 * is load-bearing — a scale-dependent failure (`ENOSPC`, `EDQUOT` partway
 * through) is the case this cannot catch cheaply.
 *
 * **A sample that could not be collected is a hard error, not a shrug.** An
 * empty sample set makes `verifyCopy` collapse to a top-level name compare
 * while still reporting success, so a layout change that stopped
 * `samplePnpmInternalLink` or `sampleDevkitLink` from matching would silently
 * un-guard the split-React failure. Each sample is therefore REQUIRED whenever
 * the location it is drawn from exists — which is the strongest form the rule
 * can take without inventing a sample the tree does not have:
 *
 * | Source has… | …then this is mandatory |
 * |---|---|
 * | `node_modules` | at least one symlink sample |
 * | `node_modules/.pnpm` | the virtual-store-internal symlink |
 * | `node_modules/@galanov-and-co` | the `link:`ed devkit symlink |
 * | `node_modules/.bin` | the executable |
 *
 * Read-set copies collect neither — they exclude `node_modules` by definition.
 * They are checked instead against the paths their read set matched (`required`)
 * and the top-level names their filter keeps.
 *
 * Exported for `workspace.unit.test.ts`: the pair (`collectCopySamples`,
 * `verifyCopy`) IS the per-copy contract, and a contract with no direct rows is
 * one whose deletion nothing notices.
 */
export async function collectCopySamples(
  source: string,
  reads?: ReadSet,
): Promise<CopySamples> {
  const entries = await readdir(source);
  if (reads !== undefined) {
    const keep = readSetFilter(source, reads);
    const topLevel = entries.filter((name) => keep(path.join(source, name))).sort();
    return { topLevel, symlinks: [], required: await resolveReadSet(source, reads) };
  }
  const topLevel = [...entries].sort();

  const symlinks: SymlinkSample[] = [];
  const pnpmInternal = await samplePnpmInternalLink(source);
  if (pnpmInternal) symlinks.push(pnpmInternal);
  const devkitLink = await sampleDevkitLink(source);
  if (devkitLink) symlinks.push(devkitLink);
  const executable = await sampleExecutable(source);

  const missing: string[] = [];
  if (entries.includes('node_modules')) {
    if (symlinks.length === 0) missing.push('any symlink under node_modules');
    if (pnpmInternal === undefined && (await hasDir(source, 'node_modules/.pnpm'))) {
      missing.push('a node_modules/.pnpm-internal symlink (samplePnpmInternalLink)');
    }
    // FROM `@galanov-and-co`, not merely "some upward link somewhere":
    // `sampleDevkitLink` falls back to any scoped/top-level upward link, and a
    // fallback match would let the canonical location stop matching unnoticed —
    // which is precisely the miss this requirement exists to prevent.
    if (
      !devkitLink?.rel.startsWith(`${DEVKIT_LINK_DIR}/`) &&
      (await hasDir(source, DEVKIT_LINK_DIR))
    ) {
      missing.push(`a symlink under ${DEVKIT_LINK_DIR} (sampleDevkitLink)`);
    }
    if (executable === undefined && (await hasDir(source, 'node_modules/.bin'))) {
      missing.push('an executable node_modules/.bin entry (sampleExecutable)');
    }
  }
  if (missing.length > 0) {
    throw new Error(
      `copyScaffold: the per-copy verification set could not be collected from ` +
        `${source} — missing ${missing.join('; ')}. Verification would silently ` +
        `degrade to a top-level name compare, so this fails here instead. Fix ` +
        `the sampler for the new layout; do not relax the requirement.`,
    );
  }
  return executable === undefined
    ? { topLevel, symlinks }
    : { topLevel, symlinks, executable };
}

/** Does `<projectDir>/<rel>` exist as a directory? */
async function hasDir(projectDir: string, rel: string): Promise<boolean> {
  return lstat(path.join(projectDir, rel)).then(
    (st) => st.isDirectory(),
    () => false,
  );
}

/**
 * Every symlink under `rel` in a read-set copy that does not resolve, project-relative.
 * Walks with `lstat`, never through a link, and skips `node_modules` (a read-set copy
 * holds none).
 */
async function danglingLinks(root: string, rel: string): Promise<string[]> {
  const dangling: string[] = [];
  const walk = async (dir: string): Promise<void> => {
    for (const entry of await readdir(path.join(root, dir), { withFileTypes: true })) {
      if (entry.name === 'node_modules') continue;
      const child = dir === '.' ? entry.name : `${dir}/${entry.name}`;
      if (entry.isDirectory()) await walk(child);
      else if (
        entry.isSymbolicLink() &&
        (await stat(path.join(root, child)).catch(() => undefined)) === undefined
      ) {
        dangling.push(child);
      }
    }
  };
  await walk(rel);
  return dangling.sort();
}

/**
 * Verify one copy against the samples `collectCopySamples` took from its
 * source. Every method goes through this — a method that errors OR fails
 * verification demotes; under a pin it is a hard error.
 *
 * Exported alongside `collectCopySamples` so the proof rows can hand it a
 * deliberately-broken copy. Nothing the ladder can be made to do produces an
 * absolutised symlink or a stripped exec bit on demand, so without direct rows
 * this whole function could be deleted unnoticed.
 */
export async function verifyCopy(dest: string, samples: CopySamples): Promise<void> {
  let actual: string[];
  try {
    actual = (await readdir(dest)).sort();
  } catch (err) {
    throw new Error(
      `the mechanism reported success but produced no readable destination ` +
        `at ${dest}: ${(err as Error).message}`,
    );
  }
  // Names, not just the count: a `cp` that nested into a populated destination
  // can land on the same count with a different set, and `extra` is what names
  // the nested project root.
  if (actual.join('\0') !== samples.topLevel.join('\0')) {
    throw new Error(
      `top-level entries differ: source has ${samples.topLevel.length}, copy ` +
        `has ${actual.length} (missing: ` +
        `${samples.topLevel.filter((n) => !actual.includes(n)).join(', ') || 'none'}` +
        `; extra: ${actual.filter((n) => !samples.topLevel.includes(n)).join(', ') || 'none'})`,
    );
  }
  for (const sample of samples.symlinks) {
    const abs = path.join(dest, sample.rel);
    const st = await lstat(abs).catch(() => undefined);
    if (!st?.isSymbolicLink()) {
      throw new Error(
        `${sample.rel} is not a symlink in the copy — links must be COPIED, ` +
          `never followed, or the copy's virtual store resolves back into the ` +
          `source (the split-React failure)`,
      );
    }
    const text = await readlink(abs);
    if (text !== sample.text) {
      throw new Error(
        `${sample.rel} link text changed: source "${sample.text}" vs copy "${text}"`,
      );
    }
  }
  for (const rel of samples.required ?? []) {
    // `stat`, not `lstat`: a link the read set copied whose target it left out
    // dangles, and the check that reads it would fail for that reason alone.
    const st = await stat(path.join(dest, rel)).catch(() => undefined);
    if (st === undefined) {
      throw new Error(
        `read-set path ${rel} is missing from the copy or does not resolve in it`,
      );
    }
    if (st.isDirectory()) {
      const dangling = await danglingLinks(dest, rel);
      if (dangling.length > 0) {
        throw new Error(
          `read-set path ${rel} holds links whose targets the read set left out: ` +
            dangling.join(', '),
        );
      }
    }
  }
  if (samples.executable !== undefined) {
    // `stat`, not `lstat`: a `.bin` entry is a symlink whose own mode is always
    // 0777, so `lstat` would make this check vacuous. Following it also proves
    // the link still RESOLVES inside the copy.
    const st = await stat(path.join(dest, samples.executable)).catch(
      () => undefined,
    );
    if (st === undefined) {
      throw new Error(`${samples.executable} does not resolve in the copy`);
    }
    if ((st.mode & 0o111) === 0) {
      throw new Error(
        `${samples.executable} lost its exec bits in the copy (mode ` +
          `0o${(st.mode & 0o777).toString(8)})`,
      );
    }
  }
}

/** Top-level entry count, or 0 when the path is absent/unreadable. */
async function topLevelCount(dir: string): Promise<number> {
  return readdir(dir).then(
    (entries) => entries.length,
    () => 0,
  );
}

/** First symlink directly inside `<projectDir>/<relDir>` matching `accept`. */
async function sampleSymlink(
  projectDir: string,
  relDir: string,
  accept: (text: string) => boolean = () => true,
): Promise<SymlinkSample | undefined> {
  const entries = await readdir(path.join(projectDir, relDir), {
    withFileTypes: true,
  }).catch(() => undefined);
  if (!entries) return undefined;
  for (const entry of entries) {
    if (!entry.isSymbolicLink()) continue;
    const rel = `${relDir}/${entry.name}`;
    const text = await readlink(path.join(projectDir, rel));
    if (accept(text)) return { rel, text };
  }
  return undefined;
}

/** How many `.pnpm` entries to look inside before giving up on a sample. */
const PNPM_SAMPLE_BUDGET = 50;

/** Where `useLocalDeps`'s `link:` overrides materialize in a scaffold. */
const DEVKIT_LINK_DIR = 'node_modules/@galanov-and-co';

/**
 * A link INSIDE the virtual store (`.pnpm/<pkg>/node_modules/<dep>`). This is
 * the half `fs.cp`'s default symlink handling breaks while the workspace half
 * still looks fine — the split that produces two evaluated copies of React.
 */
async function samplePnpmInternalLink(
  projectDir: string,
): Promise<SymlinkSample | undefined> {
  const entries = await readdir(path.join(projectDir, 'node_modules/.pnpm'), {
    withFileTypes: true,
  }).catch(() => undefined);
  if (!entries) return undefined;
  let checked = 0;
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    if (checked >= PNPM_SAMPLE_BUDGET) break;
    checked += 1;
    const found = await sampleSymlink(
      projectDir,
      `node_modules/.pnpm/${entry.name}/node_modules`,
    );
    if (found) return found;
  }
  return undefined;
}

/**
 * A `link:`ed devkit package — the relative, depth-encoding link `useLocalDeps`
 * materializes, and the one that dangles when a copy lands at the wrong depth.
 */
async function sampleDevkitLink(
  projectDir: string,
): Promise<SymlinkSample | undefined> {
  const scoped = await sampleSymlink(projectDir, DEVKIT_LINK_DIR);
  if (scoped) return scoped;
  // Fallbacks, so this half of the verification set is not silently empty on a
  // tree that materializes its links elsewhere — a sample nobody collected
  // verifies nothing. Both look for an UPWARD relative link, which is the shape
  // `fs.cp`'s default handling rewrites to an absolute path.
  const upward = (text: string): boolean => text.startsWith('../');
  const entries = await readdir(path.join(projectDir, 'node_modules'), {
    withFileTypes: true,
  }).catch(() => undefined);
  for (const entry of entries ?? []) {
    if (!entry.name.startsWith('@') || !entry.isDirectory()) continue;
    const found = await sampleSymlink(
      projectDir,
      `node_modules/${entry.name}`,
      upward,
    );
    if (found) return found;
  }
  return sampleSymlink(projectDir, 'node_modules', upward);
}

/**
 * First `node_modules/.bin/*` entry that RESOLVES and carries exec bits.
 *
 * `stat`, never `lstat`. A `.bin` entry is a symlink into the virtual store and
 * a symlink's own mode is always 0777, so `lstat` would report exec bits for
 * every entry — including one whose target has none, and including a dangling
 * one. Following the link is also what makes this sample prove the link still
 * resolves INSIDE the copy.
 *
 * Sorted, so the sample is the same entry on every run: `readdir` order is
 * filesystem-dependent, and a verification set that silently changes which
 * entry it checks is one whose failures are not reproducible.
 */
async function sampleExecutable(projectDir: string): Promise<string | undefined> {
  const entries = await readdir(path.join(projectDir, 'node_modules/.bin')).catch(
    () => undefined,
  );
  if (!entries) return undefined;
  for (const name of entries.sort()) {
    const rel = `node_modules/.bin/${name}`;
    const st = await stat(path.join(projectDir, rel)).catch(() => undefined);
    if (st && (st.mode & 0o111) !== 0) return rel;
  }
  return undefined;
}

// ─── Method probing ────────────────────────────────────────────────────────────

let methodProbe: Promise<CopyMethod> | undefined;

/**
 * The fastest method this host supports, probed ONCE per process and cached.
 *
 * `global-setup.ts` runs it in the main process and exports the answer via
 * {@link COPY_METHOD_PROBED_ENV}, because `pool: 'forks'` with the default
 * `isolate: true` starts a new process per test FILE — 24 of them — so an
 * unshared probe would run 24 times. The lazy path here stays as the fallback:
 * `workspace.unit.test.ts` runs under the DEFAULT vitest config, which has no
 * `globalSetup`.
 */
export function resolveCopyMethod(): Promise<CopyMethod> {
  const fromSetup = parseCopyMethod(
    process.env[COPY_METHOD_PROBED_ENV],
    COPY_METHOD_PROBED_ENV,
  );
  if (fromSetup !== undefined) return Promise.resolve(fromSetup);
  methodProbe ??= probeBestMethod().catch((err: unknown) => {
    methodProbe = undefined;
    throw err;
  });
  return methodProbe;
}

/**
 * Every method that works on this host, fastest first. Used by the per-method proof
 * rows so a host that cannot clonefile does not red the suite on a method it
 * structurally lacks — and so the rows it CAN run are still run. `host` replaces the
 * process's own `cp` and platform, for `workspace.unit.test.ts` only.
 */
export async function probeCopyMethods(host: CopyHost = PROCESS_HOST): Promise<CopyMethod[]> {
  const probeDir = await makeProbeTree();
  try {
    const supported: CopyMethod[] = [];
    for (const method of ALL_METHODS) {
      if (await methodWorks(method, probeDir, host)) supported.push(method);
    }
    return supported;
  } finally {
    await rm(probeDir, { recursive: true, force: true }).catch(() => undefined);
  }
}

async function probeBestMethod(): Promise<CopyMethod> {
  const probeDir = await makeProbeTree();
  try {
    for (const method of ALL_METHODS) {
      if (await methodWorks(method, probeDir, PROCESS_HOST)) {
        console.log(`[workspace] copy method ${method} selected (probed)`);
        return method;
      }
    }
  } finally {
    await rm(probeDir, { recursive: true, force: true }).catch(() => undefined);
  }
  // The `copy` method is the floor and is attempted even when the probe could not confirm
  // it — a probe failure must not be the thing that stops the suite copying.
  console.log('[workspace] no copy method probed clean; falling back to method copy');
  return 'copy';
}

/**
 * A synthetic 3-file tree in the suite base, beside the suite roots. The location
 * is the point: a probe run elsewhere cannot predict APFS/reflink support at the
 * actual destination volume. Never probe by cloning the real 1.8 GB tree.
 *
 * Not inside the suite root: `workspace.unit.test.ts` probes at module load, so
 * `vitest list` — which runs no `afterAll`, hence no `cleanupAll` — left one empty
 * root behind per listing. The probe dir is named like a root, so {@link isStaleSuiteRoot} judges a leftover
 * probe dir as it judges a root. Exported for `suite-base.unit.test.ts` only.
 */
export async function makeProbeTree(): Promise<string> {
  const dir = await mkdtemp(path.join(suiteBase().dir, suiteRootPrefix(process.pid)));
  const src = path.join(dir, 'src');
  await mkdir(path.join(src, 'nested'), { recursive: true });
  await writeFile(path.join(src, 'file.txt'), 'probe\n');
  await writeFile(path.join(src, 'nested', 'file.txt'), 'probe\n');
  await symlink('../file.txt', path.join(src, 'nested', 'link.txt'));
  return dir;
}

/**
 * Does `method` produce a faithful copy of the probe tree on `host`? The `reflink`
 * method passes only where `cp` actually clones (see {@link reflinkCpArgs}).
 */
async function methodWorks(method: CopyMethod, probeDir: string, host: CopyHost): Promise<boolean> {
  const source = path.join(probeDir, 'src');
  const dest = path.join(probeDir, `dest-${method}`);
  try {
    await rm(dest, { recursive: true, force: true });
    await attemptMethod(method, { source, dest }, host);
    const names = (await readdir(dest)).sort();
    const link = await readlink(path.join(dest, 'nested', 'link.txt'));
    return names.join(',') === 'file.txt,nested' && link === '../file.txt';
  } catch {
    return false;
  } finally {
    await rm(dest, { recursive: true, force: true }).catch(() => undefined);
  }
}

/**
 * Parse a method from an env var, or `undefined` when unset. Exported so
 * `global-setup.ts` can reject a bad `GCO_COPY_METHOD` at the cheapest point
 * rather than inside the first copy in a worker fork.
 */
export function parseCopyMethod(
  raw: string | undefined,
  envName: string,
): CopyMethod | undefined {
  if (raw === undefined || raw === '') return undefined;
  const method = ALL_METHODS.find((m) => m === raw);
  if (method === undefined) {
    throw new Error(
      `${envName}="${raw}" is not a copy method (expected clonefile, reflink or copy).`,
    );
  }
  return method;
}

function firstLine(message: string): string {
  return message.split('\n')[0] ?? message;
}

/** Number of path segments in an absolute path. */
function depthOf(absPath: string): number {
  return path.resolve(absPath).split(path.sep).filter(Boolean).length;
}

/**
 * Guard the invariant `copyScaffold`'s verbatim symlink copy depends on: the
 * source must sit at the copy's own depth, `<suiteRoot>/<mkdtemp>/<name>`.
 *
 * The two directions are not symmetric, and the asymmetry is why this is an
 * equality check rather than a one-sided one:
 *
 *  - **Copy DEEPER than the source** — the escaping links carry too few `..` to
 *    reach `/`, land mid-path, and dangle: every `link:`ed devkit package is
 *    `ENOENT`. This is the damaging direction, and the realistic regression —
 *    it is what adding one more path segment under `destParent` would produce.
 *  - **Copy SHALLOWER than the source** — the links carry too many `..`, but
 *    `..` clamps at `/`, so they still resolve to the same target. Harmless
 *    today, yet only because of how path resolution treats the filesystem root,
 *    which is not a property of this harness. Equality is what the construction
 *    actually guarantees, so equality is what is asserted.
 */
function assertCopyableDepth(source: string, suiteRoot: string): void {
  // `<suiteRoot>/<mkdtemp>/<projectName>` — the shape `copyScaffold` builds.
  const copyDepth = depthOf(suiteRoot) + 2;
  const sourceDepth = depthOf(source);
  if (sourceDepth !== copyDepth) {
    throw new Error(
      `copyScaffold: source depth (${sourceDepth}) must equal the copy's ` +
        `depth (${copyDepth}) — symlinks are copied verbatim, and the ` +
        `scaffold's \`link:\`ed devkit packages are relative links that ` +
        `encode the source's depth. A deeper copy dangles them.\n` +
        `  source:    ${source}\n  suite root: ${suiteRoot}`,
    );
  }
}

// ─── Teardown ────────────────────────────────────────────────────────────────

/** Trash directory name, created LAZILY inside the teardown path only. */
const TRASH_DIR = '.trash';

/**
 * How many reaps may run at once. Background deletes compete with tests for the
 * same disk under `fileParallelism: false`, so an uncapped fan-out relocates the
 * cost rather than removing it.
 */
const REAP_CONCURRENCY = 2;

/**
 * `fs.rm` defaults to `maxRetries: 0` and will race a still-writing orphan into
 * `ENOTEMPTY` — which `Promise.allSettled` would swallow into a silent leak.
 */
const REAP_RM = { recursive: true, force: true, maxRetries: 5, retryDelay: 200 } as const;

/**
 * What a full copy of the full-multi-stack scaffold may take. A test that sets a
 * timeout below the 15-minute default and makes a full copy adds this to the
 * budget it sets for its own work, so the copy cannot spend the budget that guards
 * the check against a hang:
 *
 *   it('…', async () => { await withMutatedCopy(…) }, 5 * 60_000 + SCAFFOLD_COPY_ALLOWANCE_MS);
 *
 * 7 minutes. The slowest full `fs.cp` copy measured on the CI fleet took 332 s:
 * 2.5 GB, about 184k entries, on an ext4 volume capped at about 72 MB/s, with
 * four runners on the box copying at once (58 copies across runs 44204544587 and
 * 44220123909, each the time recorded after its 180 s `reflink` attempt was
 * killed). 420 s leaves about a quarter over that. A read-set copy (`reads`) holds
 * no `node_modules` and takes seconds.
 */
export const SCAFFOLD_COPY_ALLOWANCE_MS = 7 * 60_000;

const reapQueue: string[] = [];
const activeReaps = new Set<Promise<void>>();

/**
 * Negative helper: copy a scaffold, hand it to a mutator, run a single check,
 * then discard the copy whether the check passed or threw. The callback's
 * return value is propagated to the caller.
 *
 *   const exit = await withMutatedCopy(projectDir, async (copy) => {
 *     await breakTypecheck(copy);            // apply the known violation
 *     return runCheck(copy, 'lint:tsc');     // run only the owning check
 *   });
 *   expect(exit.exitCode).not.toBe(0);
 *
 * Disposal is a `rename` into `<suiteRoot>/.trash/` plus a background reap, not
 * a blocking `rm`: at ~50–75 s per `rm -rf` of a 1.8 GB tree, an in-band delete
 * is roughly half the removable cost of a negative.
 */
export async function withMutatedCopy<T>(
  sourceProjectDir: string,
  body: (copyDir: string) => Promise<T>,
  opts: CopyOptions = {},
): Promise<T> {
  const copy = await copyScaffold(sourceProjectDir, opts);
  try {
    return await body(copy);
  } finally {
    // The copy lives one level below the tracked parent; discard the parent.
    await discardCopy(path.dirname(copy));
  }
}

/**
 * Move a finished copy out of the way in O(1) and delete it in the background.
 *
 * This runs in a `finally`, so it must never throw: a rename failure would
 * REPLACE the test's real exception with a filesystem error. `try { rename }
 * catch { rm }`, and if even that fails the directory goes back on `tracked` so
 * `cleanupAll` still gets it.
 */
async function discardCopy(parent: string): Promise<void> {
  tracked.delete(parent);
  const started = Date.now();
  try {
    // `parent` is `<suiteRoot>/<mkdtemp>`, so its own dirname IS the suite root
    // — read it from the path rather than from `ensureSuiteRoot()`, which would
    // re-create a root should `cleanupAll` already have run.
    // Lazily — NEVER in `ensureSuiteRoot`. `workspace.unit.test.ts` snapshots
    // `readdir(suiteRoot)` across a rejected copy, and an eagerly created
    // `.trash` would appear in that snapshot.
    const trash = path.join(path.dirname(parent), TRASH_DIR);
    await mkdir(trash, { recursive: true });
    // Same volume by construction (`.trash` is under the suite root), so the
    // rename is O(1) whatever the tree weighs.
    const target = path.join(
      trash,
      `${path.basename(parent)}-${randomBytes(6).toString('hex')}`,
    );
    await rename(parent, target);
    stats.trashed += 1;
    scheduleReap(target);
  } catch {
    try {
      await rm(parent, REAP_RM);
    } catch {
      tracked.add(parent);
    }
  } finally {
    stats.trashMs += Date.now() - started;
  }
}

/**
 * Move every stale suite root in `base` into this process's `.trash` and delete it in the background, with the
 * reaps `cleanupAll` drains (gco-devkit#536).
 *
 * `global-setup.ts` calls this through {@link reapStaleSuiteRootsIfRelocated}. Which roots are stale is
 * `isStaleSuiteRoot`'s rule. The move is a
 * `rename` into a directory only this process owns, so two runs reaping at once never delete one tree twice; the
 * loser's `rename` fails and it moves on. A root this process fails to move is named on stderr and not reaped by
 * this run. Should this process die mid-reap, its own root is stale in turn, `.trash` with it.
 *
 * Returns the names moved. `options` replaces the process probes and the `rename`, for tests only.
 */
export async function reapStaleSuiteRoots(base: string, options: ReapOptions = {}): Promise<string[]> {
  const stale = {
    self: process.pid,
    isAlive: options.isAlive ?? processIsAlive,
    startedAtMs: options.startedAtMs ?? processStartedAtMs,
  };
  const move = options.rename ?? rename;
  const candidates: string[] = [];
  for (const entry of await readdir(base, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const info = await stat(path.join(base, entry.name)).catch(() => undefined);
    // A filesystem that records no birthtime reports 0; the mtime is then the latest the root can have been born.
    const birthtimeMs = info === undefined ? 0 : info.birthtimeMs > 0 ? info.birthtimeMs : info.mtimeMs;
    if (info !== undefined && isStaleSuiteRoot({ name: entry.name, birthtimeMs }, stale)) {
      candidates.push(entry.name);
    }
  }
  if (candidates.length === 0) return [];
  const trash = path.join(await ensureSuiteRoot(), TRASH_DIR);
  await mkdir(trash, { recursive: true });
  const moved: string[] = [];
  for (const name of candidates) {
    const target = path.join(trash, `${name}-${randomBytes(6).toString('hex')}`);
    try {
      await move(path.join(base, name), target);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        console.warn(`[workspace] could not move stale suite root ${name} aside: ${(error as Error).message}`);
      }
      continue;
    }
    moved.push(name);
    scheduleReap(target);
  }
  return moved;
}

export interface ReapOptions {
  readonly isAlive?: (pid: number) => boolean;
  readonly startedAtMs?: (pid: number) => number | undefined;
  readonly rename?: (from: string, to: string) => Promise<void>;
}

/**
 * `global-setup.ts`'s reap: {@link reapStaleSuiteRoots} on a relocated base, and nothing on `os.tmpdir()`, as on
 * `main`. On a Linux runner box whose job containers share `/tmp` across pid namespaces, a pid says nothing about
 * another job's root.
 */
export async function reapStaleSuiteRootsIfRelocated(base: SuiteBase, options: ReapOptions = {}): Promise<string[]> {
  return base.relocated ? reapStaleSuiteRoots(base.dir, options) : [];
}

function scheduleReap(target: string): void {
  reapQueue.push(target);
  pumpReaps();
}

function pumpReaps(): void {
  while (activeReaps.size < REAP_CONCURRENCY && reapQueue.length > 0) {
    const target = reapQueue.shift();
    if (target === undefined) break;
    const task = reapOne(target);
    activeReaps.add(task);
    void task.finally(() => {
      activeReaps.delete(task);
      pumpReaps();
    });
  }
}

/** Never rejects — a failed reap is counted, not thrown at an empty stack. */
async function reapOne(target: string): Promise<void> {
  const started = Date.now();
  try {
    await rm(target, REAP_RM);
  } catch {
    stats.reapFailures += 1;
  } finally {
    stats.reaped += 1;
    stats.reapMs += Date.now() - started;
  }
}

/**
 * Wait for every queued and in-flight reap, before `cleanupAll` touches
 * anything else.
 *
 * Two guarantees, stated precisely because the loose version ("otherwise the
 * fork exits and SIGKILLs the reaper mid-delete") overstates this shape —
 * `cleanupAll` ends with an AWAITED `rm(suiteRoot)`, which on the happy path
 * both gives the reapers time and deletes `.trash` itself:
 *
 *  1. `cleanupAll` never resolves while a reaper is still writing.
 *  2. The trash is drained before the tracked-directory loop, **which can
 *     throw**. That is the reachable failure: an `rm` that raises `EACCES`
 *     aborts `cleanupAll` before it ever reaches `rm(suiteRoot)`, so without
 *     this drain the queued reaps would simply be abandoned mid-run.
 */
async function drainReaps(): Promise<void> {
  while (activeReaps.size > 0 || reapQueue.length > 0) {
    pumpReaps();
    await Promise.allSettled([...activeReaps]);
  }
}

/**
 * Put a path this module did not create into `cleanupAll`'s tracked set.
 *
 * The counterpart of `cleanupDir`, and the only way to reach the set with a path
 * of one's own: both producers (`makeScenarioDir`, `copyScaffold`) `mkdtemp` a
 * real directory under the suite root, so nothing outside can track a path whose
 * removal fails for a STRUCTURAL, uid-independent reason.
 *
 * `workspace.unit.test.ts` needs exactly that. `cleanupAll`'s contract is that
 * the reap drain completes BEFORE the tracked loop, and that is observable only
 * when the loop throws — but the only wedge available without this was a
 * `chmod 0o500`, which uid 0 walks straight through. CI runs as root, so there
 * the loop deleted the fixture instead of throwing, the guarantee went unmeasured,
 * and the row failed in its own teardown. Nothing in the suite proper calls this.
 */
export function trackForCleanup(dir: string): void {
  tracked.add(dir);
}

/** Remove a single tracked directory (success-path cleanup for a scenario). */
export async function cleanupDir(dir: string): Promise<void> {
  // Deliberately a blocking `rm` rather than the trash path: the one
  // significant caller (`run-e2e-checks`) runs in `afterAll`, off the critical
  // path of any test's promise, so routing it through the trash would widen the
  // teardown blast radius for no measurable gain. The asymmetry is intentional.
  await rm(dir, { recursive: true, force: true });
  tracked.delete(dir);
}

/**
 * Remove every tracked temp dir and the suite root. Call from a global
 * `afterAll` (see `acceptance/harness/setup.ts`) so a failed/aborted run
 * still cleans up.
 */
export async function cleanupAll(): Promise<void> {
  // Drain FIRST: `rm(suiteRoot)` below deletes the trash out from under any
  // still-running reaper, and the process exits immediately after.
  await drainReaps();
  logCopyStats();
  for (const dir of tracked) {
    await rm(dir, REAP_RM);
  }
  tracked.clear();
  if (suiteRootPromise) {
    const root = await suiteRootPromise.catch(() => undefined);
    if (root !== undefined) await rm(root, REAP_RM);
    suiteRootPromise = undefined;
  }
}

/**
 * Report what this process actually copied. `pool: 'forks'` gives each test
 * file its own process, so the run's total is the sum of these lines — which is
 * how the "~102 copies per run" figure is OBSERVED rather than read off the
 * source.
 */
function logCopyStats(): void {
  if (stats.copies === 0) return;
  const seconds = (ms: number): string => (ms / 1000).toFixed(1);
  console.log(
    `[workspace] copies this process: ${stats.copies} ` +
      `(clonefile=${stats.byMethod.clonefile}, reflink=${stats.byMethod.reflink}, ` +
      `copy=${stats.byMethod.copy}; demotions=${stats.demotions}) in ` +
      `${seconds(stats.copyMs)}s · trash: ${stats.trashed} renames in ` +
      `${seconds(stats.trashMs)}s · reaped ${stats.reaped} in ` +
      `${seconds(stats.reapMs)}s` +
      (stats.reapFailures > 0 ? ` (${stats.reapFailures} failed)` : ''),
  );
}

/** Ensure a directory exists (thin wrapper for tests that need a scratch dir). */
export async function ensureDir(dir: string): Promise<void> {
  await mkdir(dir, { recursive: true });
}

/**
 * Recursively list every FILE under `root`, returned as `root`-relative POSIX
 * paths (forward slashes), sorted. `.git` and `node_modules` are skipped — a
 * structural structure-tier scaffold has neither, but skipping them keeps the helper safe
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
