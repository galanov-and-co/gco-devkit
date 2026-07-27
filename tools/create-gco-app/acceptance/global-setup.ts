/**
 * Vitest globalSetup for the acceptance suite — pre-builds the two scaffolds
 * T2 and T3 share between them so the suite pays the `pnpm install` cost ONCE
 * per scaffold per run, not once per test file.
 *
 * Two shared scaffolds:
 *  - `root-only` — the absence sentinel. Covers "scaffolder works with nothing
 *    selected" bugs (e.g. root-only audit findings F1–F4).
 *  - `full-multi-stack` — the SUPERSET: 2 frontends + 2 workers + 2 Go services
 *    + 2 D1 + 2 postgres. Single installed scaffold satisfies every T2/T3
 *    check (worker/go/frontend/root/e2e/lefthook) AND the §6.7 per-instance
 *    assertions (F5/F13/F15) without needing separate multi-* scaffolds.
 *
 * Why globalSetup (vs setupFiles): vitest runs `setupFiles` per test file,
 * `globalSetup` once for the whole suite. T2 and T3 tests live in different
 * files; sharing across them requires the once-per-suite hook. globalSetup
 * runs in its OWN process — paths are passed to test workers via a JSON
 * fixture file at a known temp path (env-var propagation through vitest's
 * fork pool is timing-sensitive; a file is unambiguous).
 *
 * READ-ONLY CONTRACT: tests must NOT mutate the shared scaffolds directly.
 * Phase 2 positives read the installed state; Phase 3 negatives COPY the
 * scaffold via `withMutatedCopy` and mutate the copy. The contract is ENFORCED,
 * not merely stated: `setup()` digests each scaffold's PROTECTED SET (sources,
 * configs, `package.json`, lockfiles, `pnpm-workspace.yaml` — everything but
 * the artifacts the suite writes by design) into the fixture, and `teardown()`
 * re-digests and fails the run naming every file that moved. The enumerated
 * exclusion list lives in `harness/integrity.ts`.
 *
 * COST: ~12 min `pnpm install --frozen-lockfile` per scaffold (the dominant
 * acceptance-suite cost), run in parallel via Promise.all so wall-clock is
 * the slower of the two — typically ~12 min total. Before this refactor, T2
 * paid 12 × ~12 min = ~144 min and T3 paid another ~6 × ~12 min = ~72 min;
 * after, both layers pay 0 (they reuse what globalSetup built).
 *
 * SKIP HOOK: set `GCO_SKIP_SHARED_SCAFFOLDS=1` to skip the install for
 * T1-only runs (T1 doesn't need shared scaffolds). T2/T3 tests will then
 * fail loudly with "fixture missing" rather than silently no-op.
 */

import { readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { generateViaCreate } from './harness/generate.js';
import { runCommand } from './harness/exec.js';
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
import { cleanupAll } from './harness/workspace.js';
import { getScenario } from './scenarios.js';

/**
 * Deterministic fixture path read by `loadSharedScaffolds()` in the harness.
 * MUST match the path in `acceptance/harness/shared-scaffolds.ts`.
 */
const FIXTURE_PATH = path.join(tmpdir(), 'cga-acceptance-shared-scaffolds.json');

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
 * Build one shared scaffold: scaffold → lockfile → frozen install.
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
  console.log(`[globalSetup] "${slug}" ready at ${scaffold.projectDir}`);
  return {
    slug,
    projectDir: scaffold.projectDir,
    scenarioDir: scaffold.scenarioDir,
  };
}

export async function setup(): Promise<void> {
  if (process.env['GCO_SKIP_SHARED_SCAFFOLDS'] === '1') {
    console.log(
      '[globalSetup] GCO_SKIP_SHARED_SCAFFOLDS=1 — skipping shared scaffold ' +
        'build. T2/T3 tests will fail with "fixture missing" if scheduled.',
    );
    await rm(FIXTURE_PATH, { force: true });
    return;
  }

  // A stale fixture from a previous aborted run would point at a deleted
  // scaffold; remove it before we (re)write.
  await rm(FIXTURE_PATH, { force: true });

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
  return formatProtectedSetViolations(verifications);
}

export async function teardown(): Promise<void> {
  // Verify BEFORE cleanup — `cleanupAll` deletes the very trees being checked.
  let violations: string | undefined;
  try {
    violations = await verifyProtectedSets();
  } catch (err) {
    violations = `[acceptance] the read-only contract could not be verified: ${
      (err as Error).message
    }`;
  }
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
 * Re-exported for the harness's `loadSharedScaffolds()` so both sides agree
 * on the fixture shape and path.
 */
export const SHARED_SCAFFOLDS_FIXTURE_PATH = FIXTURE_PATH;
export type { Fixture, FixtureEntry };
