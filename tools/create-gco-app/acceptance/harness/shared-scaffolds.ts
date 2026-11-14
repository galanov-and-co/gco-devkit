/**
 * Read access to the two scaffolds vitest's globalSetup (`acceptance/
 * global-setup.ts`) pre-builds for the suite. build and run test files call
 * `loadSharedScaffolds()` from their `beforeAll` instead of running their own
 * `generateViaCreate + install` — they pay zero install cost per file because
 * globalSetup did it once for the whole run.
 *
 * READ-ONLY: the returned `GeneratedScaffold` points at directories OWNED by
 * globalSetup. Tests must not mutate sources/configs there; negatives
 * use `withMutatedCopy` to operate on a throwaway copy.
 *
 * The fixture path is defined ONCE, in `harness/fixture-path.ts`, and imported
 * by this module and by `global-setup.ts`. It used to be declared in both, with
 * a comment on each copy asking the reader to keep them in lockstep by hand.
 */

import { readFile } from 'node:fs/promises';
import { getScenario } from '../scenarios.js';
import { SHARED_SCAFFOLDS_FIXTURE_PATH as FIXTURE_PATH } from './fixture-path.js';
import type { GeneratedScaffold } from './generate.js';

interface FixtureEntry {
  readonly slug: string;
  readonly projectDir: string;
  readonly scenarioDir: string;
}

interface Fixture {
  readonly rootOnly: FixtureEntry;
  readonly fullMultiStack: FixtureEntry;
}

/** The two scaffolds every build/run test file consumes. */
export interface SharedScaffolds {
  /** Bare scaffold — no components, no databases. */
  readonly rootOnly: GeneratedScaffold;
  /**
   * Superset scaffold — 2 frontends + 2 workers + 2 Go + 2 D1 + the one postgres both Go services bind.
   * Per-instance assertions point at its named instances (`api`/`edge`,
   * `main`/`admin`, …).
   */
  readonly fullMultiStack: GeneratedScaffold;
}

/**
 * Load the pre-built shared scaffolds. Throws with a clear diagnostic if
 * globalSetup did not run or was skipped (`GCO_SKIP_SHARED_SCAFFOLDS=1`) —
 * build/run tests cannot run without these.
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
