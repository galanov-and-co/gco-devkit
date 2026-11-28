/**
 * Vitest globalSetup for the acceptance suite — pre-builds the two scaffolds
 * build and run share between them so the suite pays the `pnpm install` cost ONCE
 * per scaffold per run, not once per test file.
 *
 * Two shared scaffolds:
 *  - `root-only` — the absence sentinel. Covers "scaffolder works with nothing
 *    selected" bugs (e.g. root-only audit findings F1–F4).
 *  - `full-multi-stack` — the SUPERSET: 2 websites + 2 workers + 2 Go services
 *    + 2 D1 + the one postgres both Go services bind. Single installed
 *    scaffold satisfies every build/run check (worker/go/website/root/e2e/lefthook)
 *    AND the §6.7 per-instance assertions (F13/F15) without needing separate
 *    multi-* scaffolds. Then worker `edge` is bound to both D1s
 *    (`SHARED_D1_BINDINGS`).
 *
 * Why globalSetup (vs setupFiles): vitest runs `setupFiles` per test file,
 * `globalSetup` once for the whole suite. Build and run tests live in different
 * files; sharing across them requires the once-per-suite hook. globalSetup
 * runs in its OWN process, so anything it produces has to cross a process
 * boundary — and the two things it produces cross it differently:
 *
 *  - **The scaffold paths go in a JSON fixture file**, because they travel with
 *    a per-file protected-set digest that `teardown()` re-reads in a THIRD
 *    process. A file is the natural carrier for structured state two other
 *    processes read at different times, and it survives the round trip
 *    unambiguously. Its name is namespaced by THIS checkout
 *    (`harness/fixture-path.ts`), so the `rm`s below cannot reach another
 *    worktree's run — see that module for the collision this closes.
 *  - **The copy method goes over `process.env`** (see COPY METHOD below). It is one
 *    scalar, nothing re-reads it later, and it has been measured to arrive:
 *    vitest composes each fork's environment when the fork starts, which is
 *    after `setup()` has returned. A stale or missing value is also harmless
 *    here — the fork falls back to probing for itself.
 *  - **The run's BuildKit builder goes over `process.env` too** (`BUILDX_BUILDER`, see
 *    `harness/build-cache.ts`). `teardown()` removes it, and the build cache with it; an
 *    exit hook removes it when vitest exits without `teardown()`, as on Ctrl-C.
 *
 * READ-ONLY CONTRACT: tests must NOT mutate the shared scaffolds directly.
 * Positives read the installed state; negatives COPY the
 * scaffold via `withMutatedCopy` and mutate the copy. The contract is ENFORCED,
 * not merely stated: `setup()` digests each scaffold's PROTECTED SET (sources,
 * configs, `package.json`, lockfiles, `pnpm-workspace.yaml` — everything but
 * the artifacts the suite writes by design) into the fixture, and `teardown()`
 * re-digests and fails the run naming every file that moved. The enumerated
 * exclusion list lives in `harness/integrity.ts`.
 *
 * COST, measured on an idle host with a warm pnpm store (2026-07-28): **31 s
 * for BOTH scaffolds**, built in parallel via `Promise.all`. Each test layer
 * then pays 0 — they reuse what globalSetup built. This is NOT the suite's
 * dominant cost: 98% of build test time is the ~102 full-scaffold COPIES the
 * negatives take, which is what `harness/workspace.ts`'s copy ladder
 * addresses.
 *
 * SKIP HOOK: set `GCO_SKIP_SHARED_SCAFFOLDS=1` to skip the install for
 * structure-only runs (structure doesn't need shared scaffolds). Build/run tests will then
 * fail loudly with "fixture missing" rather than silently no-op.
 *
 * COPY METHOD: the copy mechanism is probed ONCE here and handed to the worker
 * forks via `GCO_COPY_METHOD_PROBED`. `pool: 'forks'` starts one process per test
 * file, so an unshared probe would run once per file.
 */

import { readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  addBindingTo,
  generateViaCreate,
  runLockfileOnly,
  type GeneratedScaffold,
} from './harness/generate.js';
import { runCommand } from './harness/exec.js';
import { pseudoFill } from './harness/pseudo-fill.js';
import { acceptanceLane } from './harness/lanes.js';
import { mergeLedgerParts, startLedgerRun } from './harness/ledger.js';
import { SHARED_SCAFFOLDS_FIXTURE_PATH as FIXTURE_PATH } from './harness/fixture-path.js';
import {
  digestProtectedSet,
  emptyDigestError,
  finishIntegrityCheck,
  formatProtectedSetViolations,
  unverifiableFixtureError,
  type ProtectedSetDigest,
  type ProtectedSetVerification,
  type VerifiableEntry,
} from './harness/integrity.js';
import {
  formatGitignoreDrift,
  readGitignoreEntries,
  unaccountedGitignoreEntries,
} from './harness/gitignore-drift.js';
import {
  cleanupAll,
  COPY_METHOD_ENV,
  COPY_METHOD_PROBED_ENV,
  parseCopyMethod,
  reapStaleSuiteRootsIfRelocated,
  resolveCopyMethod,
} from './harness/workspace.js';
import { refuseNodeModulesAboveBase, suiteBase } from './harness/suite-base.js';
import { getScenario, SHARED_D1_BINDINGS } from './scenarios.js';
import {
  removeBuilderOnExit,
  startAcceptanceBuilder,
  stopAcceptanceBuilder,
} from './harness/build-cache.js';

/** This run's BuildKit builder (`harness/build-cache.ts`); `teardown()` removes it. */
let builder: string | undefined;
/** Unregisters the exit hook that removes `builder` when vitest exits without `teardown()`. */
let cancelBuilderExitHook: (() => void) | undefined;

interface FixtureEntry {
  readonly slug: string;
  readonly projectDir: string;
  readonly scenarioDir: string;
  /**
   * Per-file digest of the scaffold's protected set, taken once the scaffold is
   * built. `teardown()` re-digests and diffs against it. Optional so a fixture
   * written by an older run still parses.
   */
  readonly protectedSet?: ProtectedSetDigest;
}

interface Fixture {
  readonly rootOnly: FixtureEntry;
  readonly fullMultiStack: FixtureEntry;
}

/**
 * Bind `SHARED_D1_BINDINGS.worker` to each D1 and give each its migration, as a product does after `create`, then
 * resolve the lockfile again for the packages the binding adds. Before the install, so it installs once.
 */
async function bindSharedD1s(scaffold: GeneratedScaffold): Promise<void> {
  const started = Date.now();
  for (const { database, file, sql } of SHARED_D1_BINDINGS.migrations) {
    await addBindingTo(scaffold, SHARED_D1_BINDINGS.worker, { kind: 'd1', to: database });
    await writeFile(path.join(scaffold.projectDir, 'edge', 'd1', database, 'public', 'migrations', file), sql);
  }
  await runLockfileOnly(scaffold.projectDir);
  console.log(
    `[globalSetup] bound worker ${SHARED_D1_BINDINGS.worker} to ` +
      `${SHARED_D1_BINDINGS.migrations.map((m) => m.database).join(' and ')} in ` +
      `${Math.round((Date.now() - started) / 1000)}s`,
  );
}

/**
 * Build one shared scaffold: scaffold → lockfile → (full-multi-stack: bind `edge` to both D1s, relock) → frozen
 * install → pseudo-fill.
 *
 * The `generateLockfile: true` step is what `generateViaCreate` calls
 * `pnpm install --lockfile-only` for; the explicit `--frozen-lockfile`
 * install AFTER materializes `node_modules` and verifies the lockfile.
 */
async function buildSharedScaffold(slug: string): Promise<FixtureEntry> {
  console.log(`[globalSetup] building shared scaffold "${slug}"…`);
  const scaffold = await generateViaCreate(getScenario(slug), {
    generateLockfile: true,
  });
  if (slug === 'full-multi-stack') await bindSharedD1s(scaffold);
  const install = await runCommand('pnpm', ['install', '--frozen-lockfile'], {
    cwd: scaffold.projectDir,
    timeout: 20 * 60_000,
  });
  if (install.exitCode !== 0) {
    throw new Error(
      `[globalSetup] shared scaffold install failed for "${slug}" (exit ` +
        `${install.exitCode}):\n${install.output}`,
    );
  }
  // The pseudo-filled fixture (decisions.md PD-138): a fresh scaffold ships
  // its languages translated, so this writes nothing; it throws if a shipped
  // language lacks a key, where the build (`t` throws on a missing message)
  // and `gco-i18n check` would fail closed. Run once here, before the
  // protected set is digested, so every build/run row reads a full tree.
  const fill = await pseudoFill(scaffold.projectDir, scaffold.scenarioDir);
  console.log(
    `[globalSetup] "${slug}" pseudo-filled: ${fill.calls} fake calls, ${fill.written} catalogs written`,
  );
  console.log(`[globalSetup] "${slug}" ready at ${scaffold.projectDir}`);
  return {
    slug,
    projectDir: scaffold.projectDir,
    scenarioDir: scaffold.scenarioDir,
  };
}

/**
 * Probe the copy method once, in THIS process, and export it for the worker
 * forks. A pin is honoured as-is: `GCO_COPY_METHOD` is strict, so probing under
 * one would be wasted work and could only mislead.
 *
 * The pin is parsed rather than echoed, so `GCO_COPY_METHOD=bogus` fails HERE —
 * one cheap message before anything is built — instead of at the first copy
 * inside a worker fork, minutes into a run.
 */
async function exportCopyMethod(): Promise<void> {
  const pinned = parseCopyMethod(process.env[COPY_METHOD_ENV], COPY_METHOD_ENV);
  if (pinned !== undefined) {
    console.log(`[globalSetup] copy method pinned to ${pinned} (${COPY_METHOD_ENV}) — not probing`);
    return;
  }
  const method = await resolveCopyMethod();
  process.env[COPY_METHOD_PROBED_ENV] = String(method);
  console.log(
    `[globalSetup] copy method ${method} probed once → ${COPY_METHOD_PROBED_ENV}=${method} ` +
      'for the worker forks',
  );
}

export async function setup(): Promise<void> {
  // This run's parts go under its own id; an interrupted run's parts are dropped.
  startLedgerRun();
  // A stale fixture from an earlier run points at scaffolds that no longer exist. It goes first, on both branches,
  // so a run refused below leaves none for `teardown()` to verify.
  await rm(FIXTURE_PATH, { force: true });
  // Before the skip: a run that skips the shared scaffolds still installs and type-checks its own in the base.
  refuseNodeModulesAboveBase(suiteBase());

  // Every image this run builds goes to a builder of its own, so `teardown()` can remove the build
  // cache with it. BEFORE the skip guard: a run that skips the shared scaffolds still builds images
  // (the private lane's `run-postgres-database`). `buildx create` starts nothing until a build does.
  builder = await startAcceptanceBuilder();
  if (builder !== undefined) cancelBuilderExitHook = removeBuilderOnExit(builder);

  if (process.env['GCO_SKIP_SHARED_SCAFFOLDS'] === '1') {
    console.log(
      '[globalSetup] GCO_SKIP_SHARED_SCAFFOLDS=1 — skipping shared scaffold ' +
        'build. Build/run tests will fail with "fixture missing" if scheduled.',
    );
    return;
  }

  // AFTER the skip guard: a structure-only run copies no scaffold, so probing would
  // build a suite root and spawn `python3`/`cp` for a method it never uses.
  await exportCopyMethod();

  // The relocated base's stale roots are reaped here (gco-devkit#536).
  const base = suiteBase();
  const reaped = await reapStaleSuiteRootsIfRelocated(base);
  if (reaped.length > 0) {
    console.log(`[globalSetup] reaping ${reaped.length} stale suite root(s) in ${base.dir} in the background`);
  }

  const start = Date.now();
  const [rootOnly, fullMultiStack] = await Promise.all([
    buildSharedScaffold('root-only'),
    buildSharedScaffold('full-multi-stack'),
  ]);

  // Seal the read-only contract: digest each scaffold's protected set NOW, so
  // `teardown()` can prove nothing wrote into it during the run. An EMPTY
  // digest is rejected here rather than carried — two empty digests diff clean,
  // so it would buy a green run that proved nothing.
  const fixture: Fixture = {
    rootOnly: { ...rootOnly, protectedSet: await digestProtectedSet(rootOnly.projectDir) },
    fullMultiStack: {
      ...fullMultiStack,
      protectedSet: await digestProtectedSet(fullMultiStack.projectDir),
    },
  };
  for (const entry of [fixture.rootOnly, fixture.fullMultiStack]) {
    const err = emptyDigestError(entry.slug, entry.protectedSet ?? {});
    if (err) throw new Error(err);
  }
  await writeFile(FIXTURE_PATH, JSON.stringify(fixture, null, 2));
  console.log(
    `[globalSetup] shared scaffolds ready in ${Math.round((Date.now() - start) / 1000)}s ` +
      `→ fixture written to ${FIXTURE_PATH} ` +
      `(protected set: ${Object.keys(fixture.rootOnly.protectedSet ?? {}).length} + ` +
      `${Object.keys(fixture.fullMultiStack.protectedSet ?? {}).length} files)`,
  );
}

/** Read the fixture back, or `undefined` when it is missing/unparseable. */
async function readFixtureEntries(): Promise<VerifiableEntry[] | undefined> {
  try {
    const fixture = JSON.parse(await readFile(FIXTURE_PATH, 'utf-8')) as Fixture;
    return [fixture.rootOnly, fixture.fullMultiStack].filter(Boolean);
  } catch {
    return undefined;
  }
}

/**
 * Re-digest both scaffolds and compare against the digests `setup()` sealed
 * into the fixture. Returns the failure report, or `undefined` when the
 * contract held.
 *
 * An unverifiable fixture is itself a failure unless the run asked to skip the
 * shared scaffolds: "nothing to compare" must never read as "nothing changed".
 */
async function verifyProtectedSets(): Promise<string | undefined> {
  const entries = await readFixtureEntries();
  const unverifiable = unverifiableFixtureError(
    entries,
    process.env['GCO_SKIP_SHARED_SCAFFOLDS'] === '1',
  );
  if (unverifiable) return unverifiable;
  if (!entries) return undefined; // Skip requested — nothing was built.

  const verifications: ProtectedSetVerification[] = [];
  for (const entry of entries) {
    if (!entry.protectedSet) continue; // Already reported by `unverifiable`.
    verifications.push({
      slug: entry.slug,
      before: entry.protectedSet,
      after: await digestProtectedSet(entry.projectDir),
    });
  }
  // The drift gate over what the run left behind: a gitignore a tool wrote into
  // the scaffold (after `gco-i18n sync` and the builds) names artifacts no
  // template gitignore does (gco-devkit#309).
  const drift: string[] = [];
  for (const entry of entries) {
    const report = formatGitignoreDrift(
      entry.slug,
      unaccountedGitignoreEntries(
        await readGitignoreEntries(entry.projectDir, { skipExcluded: true }),
      ),
    );
    if (report) drift.push(report);
  }
  const reports = [formatProtectedSetViolations(verifications), ...drift].filter(
    (r): r is string => r !== undefined,
  );
  return reports.length > 0 ? reports.join('\n') : undefined;
}

export async function teardown(): Promise<void> {
  // First, so nothing below can stop it: the cache it holds is what fills the Docker VM.
  if (builder !== undefined) {
    // A failed removal keeps the exit hook, which retries it from a detached process.
    if (await stopAcceptanceBuilder(builder)) {
      cancelBuilderExitHook?.();
      cancelBuilderExitHook = undefined;
    }
    builder = undefined;
  }
  // The run ledger: each file's part, merged into `acceptance/.out/ledger-[<lane>-]<shard>.json`.
  // A merge that throws fails the run at the end; it must not skip the verification and cleanup below.
  let ledgerError: string | undefined;
  try {
    const ledger = mergeLedgerParts(process.env['GCO_VITEST_SHARD'], acceptanceLane());
    if (ledger) console.log(`[globalSetup] run ledger written to ${ledger}`);
  } catch (err) {
    ledgerError = `[acceptance] the run ledger could not be written: ${(err as Error).message}`;
  }
  // Verify BEFORE cleanup — `cleanupAll` deletes the very trees being checked.
  let violations: string | undefined;
  try {
    violations = await verifyProtectedSets();
  } catch (err) {
    violations = `[acceptance] the read-only contract could not be verified: ${
      (err as Error).message
    }`;
  }
  violations = [violations, ledgerError].filter((r) => r !== undefined).join('\n') || undefined;
  // `finishIntegrityCheck` sets `process.exitCode` before running cleanup, so a
  // cleanup failure cannot convert a violation into a green run — see its
  // docstring for why each half is load-bearing.
  await finishIntegrityCheck(violations, async () => {
    // `cleanupAll` removes the suite-root that globalSetup's `makeScenarioDir`
    // calls created (each process has its OWN tracked set / suite root — test
    // worker forks clean their own roots via `setupFiles`).
    await cleanupAll();
    await rm(FIXTURE_PATH, { force: true });
  });
}

/**
 * Re-exported so both sides agree on the fixture SHAPE. The PATH is no longer
 * re-exported from here: it lives in `harness/fixture-path.ts`, and importing
 * this module to obtain it would drag the scaffolder and `harness/exec.ts`'s
 * import-time signal handlers into whatever wanted a string.
 */
export type { Fixture, FixtureEntry };
