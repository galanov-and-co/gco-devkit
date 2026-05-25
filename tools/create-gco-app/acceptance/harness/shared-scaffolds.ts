/**
 * Read access to the two scaffolds vitest's globalSetup (`acceptance/
 * global-setup.ts`) pre-builds for the suite. T2 and T3 test files call
 * `loadSharedScaffolds()` from their `beforeAll` instead of running their own
 * `generateViaCreate + install` — they pay zero install cost per file because
 * globalSetup did it once for the whole run.
 *
 * READ-ONLY: the returned `GeneratedScaffold` points at directories OWNED by
 * globalSetup. Tests must not mutate sources/configs there; Phase 3 negatives
 * use `withMutatedCopy` to operate on a throwaway copy.
 *
 * The fixture path MUST stay in lockstep with `global-setup.ts` — both modules
 * resolve to the same OS temp path.
 */

import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { getScenario } from '../scenarios.js';
import type { GeneratedScaffold } from './generate.js';

/**
 * Deterministic fixture path written by `global-setup.ts`. Kept here too
 * (rather than imported) because vitest's globalSetup module is OUTSIDE the
 * harness barrel and importing it would risk re-running setup logic at
 * module-load time in test workers.
 */
const FIXTURE_PATH = path.join(tmpdir(), 'cga-acceptance-shared-scaffolds.json');

interface FixtureEntry {
  readonly slug: string;
  readonly projectDir: string;
  readonly scenarioDir: string;
}

interface Fixture {
  readonly rootOnly: FixtureEntry;
  readonly fullMultiStack: FixtureEntry;
}

/** The two scaffolds every T2/T3 test file consumes. */
export interface SharedScaffolds {
  /** Bare scaffold — no components, no databases. */
  readonly rootOnly: GeneratedScaffold;
  /**
   * Superset scaffold — 2 frontends + 2 workers + 2 Go + 2 D1 + 2 postgres.
   * Per-instance assertions point at its named instances (`api`/`edge`,
   * `main`/`admin`, …).
   */
  readonly fullMultiStack: GeneratedScaffold;
}

/**
 * Load the pre-built shared scaffolds. Throws with a clear diagnostic if
 * globalSetup did not run or was skipped (`GCO_SKIP_SHARED_SCAFFOLDS=1`) —
 * T2/T3 tests cannot run without these.
 */
export async function loadSharedScaffolds(): Promise<SharedScaffolds> {
  let raw: string;
  try {
    raw = await readFile(FIXTURE_PATH, 'utf-8');
  } catch (err) {
    throw new Error(
      `[acceptance] Shared scaffolds fixture missing at ${FIXTURE_PATH}.\n` +
        `This file is written by acceptance/global-setup.ts at the start of ` +
        `the acceptance run. Either globalSetup failed, was skipped ` +
        `(GCO_SKIP_SHARED_SCAFFOLDS=1), or the test was invoked outside ` +
        `vitest. Underlying error: ${(err as Error).message}`,
    );
  }
  const parsed = JSON.parse(raw) as Fixture;
  return {
    rootOnly: scaffoldFromFixture(parsed.rootOnly),
    fullMultiStack: scaffoldFromFixture(parsed.fullMultiStack),
  };
}

function scaffoldFromFixture(entry: FixtureEntry): GeneratedScaffold {
  return {
    scenario: getScenario(entry.slug),
    mode: 'create',
    projectDir: entry.projectDir,
    scenarioDir: entry.scenarioDir,
    hasLockfile: true,
  };
}
