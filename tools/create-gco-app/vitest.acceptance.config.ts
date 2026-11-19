/**
 * Vitest config for the scaffold-and-execute ACCEPTANCE suite (Part 2).
 *
 * Deliberately SEPARATE from `vitest.config.ts` (the default `pnpm test`):
 *  - The default config runs two projects — `scaffolder` (`src/**\/*.test.ts`,
 *    `scripts/**\/*.test.ts` and the harness's own `acceptance/**\/*.unit.test.ts`)
 *    and `templates` (the template unit tests devkit can run). Acceptance tests
 *    live under `acceptance/` and are named `*.acceptance.test.ts`, so neither
 *    project picks them up — the default suite's ~730 tests across ~43 files
 *    stay fast. (Approximate on purpose: an exact count here goes stale on the
 *    next test added and says nothing a reader needs. It was wrong by 44 tests
 *    and 2 files before this comment was rewritten.)
 *  - These tests scaffold real projects and run real tooling (`pnpm install`,
 *    `tsc`, `docker compose`, …), so they need a generous timeout and run
 *    one-file-at-a-time to keep temp-dir / port usage bounded.
 *
 * Run via `pnpm test:acceptance` (both lanes at once, `harness/lanes.ts`),
 * or one lane with `test:acceptance:shared` or `test:acceptance:private`.
 *
 * SKIP GUARD: the run declares the capabilities it expects in
 * `GCO_ACCEPTANCE_CAPS`; an absent DECLARED capability throws inside the gate,
 * and only an absent UNDECLARED one may skip. The reporter's allow list is
 * derived HERE from the same probe module the gates use — `NoUnexpectedSkips`
 * takes `allow` in its constructor in this (main) process, while the gates run
 * in forked workers with no channel back. `harness/capabilities.ts` probes with
 * plain `execFileSync` and imports nothing from vitest, so importing it here is
 * safe.
 */

import { NoUnexpectedSkips } from '@galanov-and-co/vitest-no-skips';
import { configDefaults, defineConfig } from 'vitest/config';
import {
  ALLOW_SKIPS_ENV,
  shareProbeVerdicts,
  skipAllowList,
  undeclaredMissingCapabilities,
} from './acceptance/harness/capabilities.js';
import { acceptanceLane, laneFileFilter } from './acceptance/harness/lanes.js';
import { confineGitBelowAcceptanceRoots } from './acceptance/harness/outside-any-repository.js';
import { acceptanceReporters } from './acceptance/harness/reporters.js';

// Before anything spawns: no repository above `$TMPDIR` or the suite base is discoverable for the rest of the run,
// `global-setup.ts` and the workers forked from this process included (gco-devkit#1037).
confineGitBelowAcceptanceRoots();

// A collection-only run (`GCO_ACCEPTANCE_PROBE_ONCE=1`) probes each capability here, once, and the forks read the
// verdicts from the env they inherit instead of probing again per file (`harness/capabilities.ts`).
shareProbeVerdicts();

/**
 * `-t`-filtered proof runs report every filtered-OUT test as skipped, so the
 * reporter has to come off for those. `GCO_ACCEPTANCE_ALLOW_SKIPS=1` is that
 * documented escape hatch — a full run must never set it.
 * `GCO_ACCEPTANCE_JSON_REPORT=<path>` appends the JSON reporter CI's per-file
 * times come from (`harness/reporters.ts`).
 */
const reporters = acceptanceReporters({
  env: process.env,
  allowSkipsEnv: ALLOW_SKIPS_ENV,
  noUnexpectedSkips: () =>
    new NoUnexpectedSkips({ allow: skipAllowList(undeclaredMissingCapabilities()) }),
});

/**
 * The lane's files (`harness/lanes.ts`): `GCO_ACCEPTANCE_LANE=private` runs only
 * the files that build their own scaffolds, `shared` every other one, and no
 * lane every file.
 */
const lane = laneFileFilter(acceptanceLane());

export default defineConfig({
  test: {
    environment: 'node',
    reporters,
    // ONLY acceptance tests — never the default `*.test.ts` suite.
    include: lane.include ? [...lane.include] : ['acceptance/**/*.acceptance.test.ts'],
    exclude: [...configDefaults.exclude, ...(lane.exclude ?? [])],
    // Generous: a single acceptance test may generate a scaffold and run an
    // install + typecheck. Per-check tests can still tighten via `it`-level
    // timeouts; this is the ceiling.
    testTimeout: 15 * 60_000,
    hookTimeout: 15 * 60_000,
    // Suite-wide temp-dir cleanup safety net (§6.8).
    setupFiles: ['acceptance/harness/setup.ts'],
    // Build the two shared scaffolds (`root-only` + `full-multi-stack`) ONCE
    // per suite run so the build and run tiers don't each pay their own `pnpm install`.
    // See `acceptance/global-setup.ts` for the read-only contract and the
    // GCO_SKIP_SHARED_SCAFFOLDS escape hatch for structure-only iteration.
    globalSetup: ['acceptance/global-setup.ts'],
    // Acceptance tests are heavy (real installs, Docker, ports). Run files
    // serially so build/run scenarios do not contend; within a file, tests are
    // ordered by the suite author. Vitest 4 promoted the old `poolOptions`
    // to top-level: `fileParallelism: false` + `maxWorkers: 1` is the
    // single-fork equivalent. Vitest 4 no longer exposes the old
    // `minWorkers` pool option on this config shape.
    pool: 'forks',
    fileParallelism: false,
    maxWorkers: 1,
  },
});
