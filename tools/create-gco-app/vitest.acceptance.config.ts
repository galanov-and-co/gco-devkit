/**
 * Vitest config for the scaffold-and-execute ACCEPTANCE suite (Part 2).
 *
 * Deliberately SEPARATE from `vitest.config.ts` (the default `pnpm test`):
 *  - The default config globs `src/**\/*.test.ts`, `scripts/**\/*.test.ts` and
 *    the harness's own `acceptance/**\/*.unit.test.ts`. Acceptance tests live
 *    under `acceptance/` and are named `*.acceptance.test.ts`, so the default
 *    suite never picks them up — its 310 tests across 16 files stay fast.
 *  - These tests scaffold real projects and run real tooling (`pnpm install`,
 *    `tsc`, `docker compose`, …), so they need a generous timeout and run
 *    one-file-at-a-time to keep temp-dir / port usage bounded.
 *
 * Run via `pnpm test:acceptance`.
 */

import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    // ONLY acceptance tests — never the default `*.test.ts` suite.
    include: ['acceptance/**/*.acceptance.test.ts'],
    // Generous: a single acceptance test may generate a scaffold and run an
    // install + typecheck. Per-check tests can still tighten via `it`-level
    // timeouts; this is the ceiling.
    testTimeout: 15 * 60_000,
    hookTimeout: 15 * 60_000,
    // Suite-wide temp-dir cleanup safety net (§6.8).
    setupFiles: ['acceptance/harness/setup.ts'],
    // Build the two shared scaffolds (`root-only` + `full-multi-stack`) ONCE
    // per suite run so T2 and T3 don't each pay their own `pnpm install`.
    // See `acceptance/global-setup.ts` for the read-only contract and the
    // GCO_SKIP_SHARED_SCAFFOLDS escape hatch for T1-only iteration.
    globalSetup: ['acceptance/global-setup.ts'],
    // Acceptance tests are heavy (real installs, Docker, ports). Run files
    // serially so T2/T3 scenarios do not contend; within a file, tests are
    // ordered by the suite author. Vitest 4 promoted the old `poolOptions`
    // to top-level: `fileParallelism: false` + `maxWorkers: 1` is the
    // single-fork equivalent.
    pool: 'forks',
    fileParallelism: false,
    maxWorkers: 1,
    minWorkers: 1,
  },
});
