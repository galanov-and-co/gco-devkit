/**
 * Shared-scaffold read-only contract, made enforceable.
 *
 * `global-setup.ts` builds two scaffolds that every build/run file reads. The
 * contract says tests must not mutate their sources, configs, `package.json`,
 * lockfiles or `pnpm-workspace.yaml` — negatives copy first. That
 * contract used to be prose only, so a positive that wrote into the shared tree
 * (build's d1 `db:check` injecting a `probe_<ts>` column) polluted the fixture
 * every later test read, and the whole run still reported green.
 *
 * This module turns the contract into a checksum: `global-setup.ts` digests the
 * PROTECTED SET once the scaffolds are built and re-digests it in `teardown()`,
 * failing the run and naming every file that was added, removed or changed.
 *
 * ── The protected set ────────────────────────────────────────────────────────
 * Everything under the scaffold EXCEPT the artifacts the suite is meant to
 * write into a pristine tree. Two exclusion categories, both enumerated below
 * rather than inferred, so extending them is a deliberate, reviewable act:
 *
 *  1. Artifacts the scaffolded project itself declares generated — every entry
 *     is a directory/file from the templates' own gitignore files, under
 *     `templates/root` and `templates/components`: `dist`, `node_modules`,
 *     `.astro`, `.wrangler`, the report dirs, and the `semgrep.json` /
 *     `gitleaks.json` scan reports.
 *  2. Codegen output the suite legitimately regenerates in place, plus the
 *     Playwright VRT baselines (any directory ending `-snapshots`), which
 *     `vrt:update` bootstraps against the shared scaffold by design. The two
 *     codegen tails differ in strength, and the difference matters:
 *       - `pkg/api` shelters a tree the Go template genuinely SHIPS
 *         (`api.gen.go`, `spec.go`, `spec.gen.yaml`, gitignored nowhere), so it
 *         masks `changed` as well as `added`. It is the widest entry here; a
 *         test corrupting a committed `pkg/api` source would be invisible to
 *         this contract, and only `openapi-codegen-check` would catch it.
 *       - `src/generated` is shipped by NO template — `openapi:codegen` creates
 *         it during the run — so it only ever prevents an `added` entry. It is
 *         committed in a generated PROJECT, which is not the same claim.
 *       - `src/uniwind-types.d.ts` is the one FILE tail: Metro emits Uniwind's
 *         generated className typings on every mobile build, so `build` writes
 *         it into whatever tree it runs in. Gitignored, so it only ever
 *         prevents an `added` entry.
 *
 * Anything else — `.ts`, `.go`, `.astro`, `package.json`, `pnpm-lock.yaml`,
 * `pnpm-workspace.yaml`, `.github/workflows/**`, drizzle `migrations/` and
 * `meta/` — is protected, and a change to it fails the run.
 *
 * When a NEW legitimately-written artifact appears, add it here with a comment
 * saying which check writes it. Do not widen an existing entry to make a run
 * green: the vagueness of "idempotent artifacts are tolerated" is exactly what
 * hid the `db:check` pollution. `integrity.unit.test.ts` reads the templates'
 * gitignores and fails when one of their entries is not accounted for here —
 * that gate exists because `.seo` was missed on the first pass, the one
 * website entry written WITHOUT a trailing slash.
 *
 * MATCHING IS BY BASENAME, at any depth (the path TAILS are the exception —
 * they anchor) — broader than the gitignores, which anchor some entries to a
 * component root (`/ios/`, `/android/`). A committed source directory named
 * `dist`, `bin`, `ios`, `android` or `coverage` would therefore go unprotected.
 * No template ships one; `integrity.unit.test.ts` asserts that, so the gap
 * stays theoretical rather than latent.
 */

import { createHash } from 'node:crypto';
import { readdir, readFile, readlink } from 'node:fs/promises';
import path from 'node:path';

/**
 * Per-file digest of a scaffold's protected set, keyed by project-relative
 * POSIX path. Per-file (rather than one aggregate hash) so a mismatch can name
 * the offending files instead of only asserting that something moved.
 */
export type ProtectedSetDigest = Readonly<Record<string, string>>;

/** What changed between two digests of the same scaffold. */
export interface ProtectedSetDiff {
  readonly added: readonly string[];
  readonly removed: readonly string[];
  readonly changed: readonly string[];
}

/**
 * Directory names pruned wherever they occur. Every entry is a generated
 * artifact the scaffolded project gitignores — see the templates' `gitignore`
 * files.
 *
 * `messages` is deliberately ABSENT, and that absence is load-bearing: a mobile
 * component's per-locale catalogs (`mobile/<name>/messages/<tag>.json`) are
 * committed source, not build output, and no template gitignore names them — so
 * they land INSIDE the protected set and a test that rewrites or deletes one
 * fails the run. Adding `messages` here would silently unprotect translated
 * content, which is the one kind of file in the scaffold that cannot be
 * regenerated.
 */
export const EXCLUDED_DIR_NAMES: ReadonlySet<string> = new Set([
  // Never part of the scaffold's own sources.
  'node_modules',
  '.git',
  // Build output — root, website, worker, mobile.
  'dist',
  'bin',
  'web-build',
  '.astro',
  '.expo',
  '.wrangler',
  // An SSR website's Build Output and generated types (`astro build` writes them).
  '.cloudflare',
  // `build:release` (an SSR website, gco-devkit#739) keeps each environment's build here until it assembles dist/.
  '.release-build',
  '.bootstrap',
  '.lefthook',
  // Continuous Native Generation output (mobile) — regenerated, never committed.
  'ios',
  'android',
  // Test / scan / report artifacts.
  'coverage',
  '.unit-tests',
  '.integration-tests',
  '.e2e',
  '.vrt',
  '.a11y',
  '.performance',
  '.psi-reports',
  '.lighthouseci',
  '.visual-validation',
  // `seo:check` writes `<cwd>/.seo/seo-validation-{<ts>,latest}.json`
  // unconditionally (`generateJson` defaults true), and its positive
  // runs against the SHARED scaffold's website dir.
  '.seo',
  'test-results',
  'playwright-report',
  // The UI library's built Storybook (`visual:build`), and what its page check, comparison and shots write.
  'storybook-static',
  '.visual',
]);

/**
 * Project-relative path TAILS whose subtree is pruned — codegen and i18n sync
 * output the suite writes into the tree (`openapi:codegen`, `make
 * openapi-codegen`, `gco-i18n sync`). Matched against a directory's project-relative POSIX path,
 * so `mobile/app/src/generated` and `server/api/pkg/api` both prune while an
 * unrelated `pkg/` or `src/` does not.
 */
export const EXCLUDED_DIR_TAILS: readonly string[] = [
  'src/generated',
  'pkg/api',
  // The gitignored directories `gco-i18n sync` builds from the committed
  // `i18n/`. Every script that runs sync first (`build`, `dev`, `test:unit`,
  // `test:integration`, mobile `lint:tsc`) rewrites them, so a shared scaffold
  // acquires them without any check asking for them. `i18n/` and sync's
  // committed outputs (`locales.ts`, `messages.d.ts`, `catalogs.ts`,
  // `expo-locales.json`) stay protected.
  //  - the compiled catalogs and workerd format data of a Worker and a website;
  'public/_i18n',
  //  - a website's browser format-data modules;
  'src/i18n/intl',
  //  - the mobile app's compiled catalogs and OS strings.
  'src/utils/i18n/catalogs',
  'native-strings',
  // The types of the UI library's class names (`types:css`, which its type check and Storybook run first).
  'ui-library/generated',
];

/**
 * Playwright writes VRT baselines to `<spec>.ts-snapshots/`. They are committed
 * in a real project, but the suite bootstraps them against the shared scaffold
 * with `vrt:update`.
 */
const SNAPSHOT_DIR_SUFFIX = '-snapshots';

/** File names pruned wherever they occur — all gitignored report artifacts. */
const EXCLUDED_FILE_NAMES: ReadonlySet<string> = new Set([
  'semgrep.json',
  'gitleaks.json',
  'osv-scan.log',
  'coverage.out',
  '.DS_Store',
  '.eslintcache',
  '.stylelintcache',
]);

/** File-name suffixes pruned wherever they occur (tsc/eslint caches, logs). */
const EXCLUDED_FILE_SUFFIXES: readonly string[] = ['.log', '.tsbuildinfo'];

/**
 * Project-relative path TAILS of single FILES that are pruned — gitignored
 * codegen the suite regenerates in place. Matched like `EXCLUDED_DIR_TAILS`
 * (whole path, or a `/`-anchored tail), so `mobile/rider/src/uniwind-types.d.ts`
 * prunes while an unrelated `uniwind-types.d.ts` elsewhere does not. The
 * basename lists above would prune it at ANY depth, which is the widening this
 * module's own failure message forbids.
 */
export const EXCLUDED_FILE_TAILS: readonly string[] = [
  // Uniwind's generated className typings. `withUniwindConfig({ dtsFile })`
  // emits it whenever Metro builds the mobile app, so `build` (`expo export`)
  // writes it into whatever tree it runs in — including the shared scaffold.
  // Gitignored, authored by nobody.
  'src/uniwind-types.d.ts',
];

/** True when a directory at this project-relative POSIX path is pruned. */
export function isExcludedDir(relPath: string): boolean {
  const name = relPath.slice(relPath.lastIndexOf('/') + 1);
  if (EXCLUDED_DIR_NAMES.has(name)) return true;
  if (name.endsWith(SNAPSHOT_DIR_SUFFIX)) return true;
  return EXCLUDED_DIR_TAILS.some(
    (tail) => relPath === tail || relPath.endsWith(`/${tail}`),
  );
}

/** True when a file at this project-relative POSIX path is pruned. */
export function isExcludedFile(relPath: string): boolean {
  const name = relPath.slice(relPath.lastIndexOf('/') + 1);
  if (EXCLUDED_FILE_NAMES.has(name)) return true;
  if (EXCLUDED_FILE_SUFFIXES.some((suffix) => name.endsWith(suffix))) {
    return true;
  }
  return EXCLUDED_FILE_TAILS.some(
    (tail) => relPath === tail || relPath.endsWith(`/${tail}`),
  );
}

/**
 * True when a file at this project-relative POSIX path belongs to the protected
 * set — i.e. neither it nor any ancestor directory is excluded.
 */
export function isProtectedPath(relPath: string): boolean {
  if (isExcludedFile(relPath)) return false;
  const segments = relPath.split('/');
  for (let i = 1; i < segments.length; i++) {
    if (isExcludedDir(segments.slice(0, i).join('/'))) return false;
  }
  return true;
}

/** sha256 of a buffer/string, hex. */
function sha256(content: Buffer | string): string {
  return createHash('sha256').update(content).digest('hex');
}

/**
 * Digest every protected file under `projectDir`. Symlinks are digested by
 * their LINK TEXT (never followed) so a relinked scaffold is visible without
 * walking outside the tree; unreadable entries digest as a sentinel rather than
 * aborting the walk, because an integrity check that throws mid-walk would mask
 * the very mismatch it exists to report.
 */
export async function digestProtectedSet(
  projectDir: string,
): Promise<ProtectedSetDigest> {
  const digest: Record<string, string> = {};

  async function walk(absDir: string, relDir: string): Promise<void> {
    let entries;
    try {
      entries = await readdir(absDir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const rel = relDir ? `${relDir}/${entry.name}` : entry.name;
      const abs = path.join(absDir, entry.name);
      if (entry.isDirectory()) {
        if (!isExcludedDir(rel)) await walk(abs, rel);
        continue;
      }
      if (isExcludedFile(rel)) continue;
      try {
        digest[rel] = entry.isSymbolicLink()
          ? `link:${sha256(await readlink(abs))}`
          : sha256(await readFile(abs));
      } catch (err) {
        digest[rel] = `unreadable:${(err as Error).message}`;
      }
    }
  }

  await walk(projectDir, '');
  return digest;
}

/** Compare two digests of the same scaffold. Sorted, so messages are stable. */
export function diffProtectedSets(
  before: ProtectedSetDigest,
  after: ProtectedSetDigest,
): ProtectedSetDiff {
  const added: string[] = [];
  const removed: string[] = [];
  const changed: string[] = [];
  for (const [rel, hash] of Object.entries(before)) {
    const now = after[rel];
    if (now === undefined) removed.push(rel);
    else if (now !== hash) changed.push(rel);
  }
  for (const rel of Object.keys(after)) {
    if (before[rel] === undefined) added.push(rel);
  }
  return {
    added: added.sort(),
    removed: removed.sort(),
    changed: changed.sort(),
  };
}

/** True when nothing in the protected set moved. */
export function isUnchanged(diff: ProtectedSetDiff): boolean {
  return (
    diff.added.length === 0 &&
    diff.removed.length === 0 &&
    diff.changed.length === 0
  );
}

/** Cap on how many paths a violation message lists per category. */
const MAX_LISTED = 25;

function listSection(title: string, paths: readonly string[]): string[] {
  if (paths.length === 0) return [];
  const shown = paths.slice(0, MAX_LISTED).map((p) => `      ${p}`);
  if (paths.length > MAX_LISTED) {
    shown.push(`      … and ${paths.length - MAX_LISTED} more`);
  }
  return [`    ${title} (${paths.length}):`, ...shown];
}

/** Human-readable violation report naming every path that moved. */
export function formatProtectedSetDiff(
  slug: string,
  diff: ProtectedSetDiff,
): string {
  return [
    `  shared scaffold "${slug}" — protected set was MUTATED during the run:`,
    ...listSection('changed', diff.changed),
    ...listSection('added', diff.added),
    ...listSection('removed', diff.removed),
  ].join('\n');
}

/**
 * Reject a digest that came back empty.
 *
 * `digestProtectedSet` swallows a failed `readdir` and returns `{}` so a walk
 * error cannot mask a mismatch mid-run — but `{}` vs `{}` diffs clean and would
 * pass forever. `setup()` calls this so an unreadable or wrong scaffold path is
 * caught while it is still a setup bug, not a silent green.
 */
export function emptyDigestError(
  slug: string,
  digest: ProtectedSetDigest,
): string | undefined {
  if (Object.keys(digest).length > 0) return undefined;
  return (
    `[acceptance] shared scaffold "${slug}" digested ZERO protected files. ` +
    `Two empty digests compare equal, so the read-only contract would pass ` +
    `vacuously for the whole run. The scaffold path is wrong, unreadable, or ` +
    `the exclusion list in acceptance/harness/integrity.ts now swallows the ` +
    `entire tree.`
  );
}

/** The fixture shape the teardown audit needs from each scaffold entry. */
export interface VerifiableEntry {
  readonly slug: string;
  readonly projectDir: string;
  readonly protectedSet?: ProtectedSetDigest;
}

/**
 * Reject a fixture that cannot be verified.
 *
 * A missing fixture is legitimate only under `GCO_SKIP_SHARED_SCAFFOLDS=1`.
 * Anywhere else, "no fixture" and "no digests" are indistinguishable from a
 * clean run unless they are made loud — the absence of evidence reading as
 * evidence of absence is the failure mode this whole module exists to close.
 */
export function unverifiableFixtureError(
  entries: readonly VerifiableEntry[] | undefined,
  skipRequested: boolean,
): string | undefined {
  if (skipRequested) return undefined;
  if (entries === undefined) {
    return (
      `[acceptance] the shared-scaffold fixture is missing or unparseable at ` +
      `teardown, and GCO_SKIP_SHARED_SCAFFOLDS is not set. The read-only ` +
      `contract could not be verified for this run.`
    );
  }
  const undigested = entries.filter((e) => !e.protectedSet).map((e) => e.slug);
  if (undigested.length === 0) return undefined;
  return (
    `[acceptance] shared scaffold(s) ${undigested.join(', ')} carry no ` +
    `protected-set digest, so the read-only contract could not be verified ` +
    `for them. setup() must digest every scaffold it writes to the fixture.`
  );
}

/**
 * Close out the integrity check: fail the run for `violations`, and run
 * `cleanup` exactly once either way.
 *
 * `process.exitCode` is set the moment the verdict is known and BEFORE cleanup,
 * and cleanup's own failure is reported rather than propagated. Both halves are
 * load-bearing: a throw from a globalSetup teardown is reported as "error
 * during close" and vitest still exits 0 (measured), so the exit code is what
 * turns the report into a failure — and `cleanupAll` calls `fs.rm` with no
 * retries against trees an orphaned process may still be writing, so a
 * plausible `ENOTEMPTY` must not be able to discard a real violation.
 */
export async function finishIntegrityCheck(
  violations: string | undefined,
  cleanup: () => Promise<void>,
): Promise<void> {
  if (violations) process.exitCode = 1;
  try {
    await cleanup();
  } catch (err) {
    console.error(
      `[acceptance] teardown cleanup failed (temp dirs may leak): ` +
        `${(err as Error).message}`,
    );
  }
  if (violations) throw new Error(violations);
}

/** One scaffold's before/after pair, as `teardown()` assembles it. */
export interface ProtectedSetVerification {
  readonly slug: string;
  readonly before: ProtectedSetDigest;
  readonly after: ProtectedSetDigest;
}

/**
 * Build the run-failing message for every scaffold whose protected set moved,
 * or `undefined` when all of them held. Pure, so the wording is unit-tested.
 */
export function formatProtectedSetViolations(
  verifications: readonly ProtectedSetVerification[],
): string | undefined {
  const reports = verifications
    .map((v) => ({ slug: v.slug, diff: diffProtectedSets(v.before, v.after) }))
    .filter((r) => !isUnchanged(r.diff))
    .map((r) => formatProtectedSetDiff(r.slug, r.diff));
  if (reports.length === 0) return undefined;
  return [
    '',
    '✖ acceptance: the shared-scaffold READ-ONLY CONTRACT was broken.',
    '',
    ...reports,
    '',
    'Every build/run file reads these scaffolds, so a write here silently changes',
    'what every later test validates. Negatives must mutate a COPY',
    '(`withMutatedCopy`), and a positive that needs to write must copy too.',
    'If the path above is a legitimately-generated artifact, add it to the',
    'exclusion list in `acceptance/harness/integrity.ts` — do not widen an',
    'existing entry to make the run green.',
    '',
  ].join('\n');
}
