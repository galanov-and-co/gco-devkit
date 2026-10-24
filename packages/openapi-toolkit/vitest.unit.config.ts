import { NoUnexpectedSkips } from '@galanov-and-co/vitest-no-skips';
import { defineConfig } from 'vitest/config';

// The unit scope: pure, in-process tests, budgeted tight so a hang is caught
// rather than waited out. `vitest.config.ts` extends this file as its `unit`
// project, so a bare `vitest run` gives these files the same 10 s and
// not the integration scope's 60 s.
//
// No `passWithNoTests`: with it absent (vitest's default is false) a run of this
// config whose glob collects nothing exits 1 with `No test files found`
// (`rules/frontend/testing.md` §3 — "every suite in the gate must fail when it
// collects no test file"). Measured: that is true of `pnpm test:unit`, which
// loads this file AS the root config; it is NOT true of the `unit` PROJECT inside
// `vitest.config.ts`, where vitest 4.1.11 reports an empty project as passing
// whatever `passWithNoTests` says — which is why
// `vitest-project-globs.unit.test.ts` exists to fail instead.
//
// `.js` as well as `.ts`: `local/test-filename-pattern` admits both
// (`packages/eslint-rules/src/plugin/rules/test-filename-pattern.ts:12`), so a
// lint-legal `*.unit.test.js` must be collected by this project rather than by
// nothing.
//
// `coverage` is enforced from HERE, by `pnpm test:unit`, which passes
// `--coverage` and loads this file as the root config — and so by `test`,
// `test:all` and `quality:local`, which all run it (gco-devkit#239). `coverage`
// is a root-only option, so these keys are inert while this file is an
// `extends`-ed project — see `vitest.config.ts`, which declares the provider at
// its own root so `vitest run --coverage` on the delegating config is not a
// missing-dependency crash.
export default defineConfig({
  test: {
    include: ['**/*.unit.test.{ts,js}'],
    testTimeout: 10_000,
    reporters: ['default', new NoUnexpectedSkips()],
    coverage: {
      provider: 'istanbul',
      thresholds: {
        lines: 90,
        functions: 90,
        branches: 90,
        statements: 90,
      },
    },
  },
});
