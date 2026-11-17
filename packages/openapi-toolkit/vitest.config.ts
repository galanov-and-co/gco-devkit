import { NoUnexpectedSkips } from '@galanov-and-co/vitest-no-skips';
import { defineConfig } from 'vitest/config';

import { ALLOWED_SKIPS } from './vitest.skip-allowlist.js';

// The config a bare `vitest` reaches: `test:watch`, and any `vitest run` given
// no `--config`. The `test` script CI runs
// (`pnpm -r --workspace-concurrency=1 --if-present run test`, devkit-ci.yml's
// "Run tests (if test scripts exist)" step) is `pnpm test:all`, which loads the
// two scoped configs as ROOT configs, because only a root config can enforce the
// unit scope's coverage thresholds (gco-devkit#239).
//
// It delegates to the SAME two scoped configs `test:all` — and therefore
// `test` and `quality:local` — runs, so every budget has exactly one source.
// Before this delegation this config set no budget at all, so CI ran the
// `*.integration.test.ts` files at vitest's 5000 ms default, file-parallel, while
// `quality:local` ran them at 60 s serial (gco-devkit#590).
//
// Collection: the two projects' globs together admit every filename
// `local/test-filename-pattern` admits — the four infixes `unit`, `integration`,
// `e2e`, `vrt` × `.ts`/`.js`
// (`packages/eslint-rules/src/plugin/rules/test-filename-pattern.ts:12`). That is
// a narrowing of vitest's default glob (`**/*.{test,spec}.?(c|m)[jt]s?(x)`),
// which this config used before, and the shapes it drops are named here with what
// catches each one:
//  - an infix-less `*.test.ts` and a `*.spec.ts` — LINT ERRORS in this package
//    (measured: `local/test-filename-pattern` via `eslint.config.js:23-26`), so
//    they cannot reach a green `pnpm lint:code`;
//  - a `.tsx`/`.jsx`/`.cts`/`.mts` spelling, or a `*.test.js` with no infix —
//    NOT linted here, because that eslint block globs `src/__tests__/**\/*.ts`
//    only (measured: such a file produced no `local/test-filename-pattern`
//    error). For these the only net is `vitest-project-globs.unit.test.ts`, which
//    walks the package for anything shaped `*.{test,spec}.[cm]?[jt]sx?` and fails
//    on any that no project collects — and also fails if the lint rule starts
//    admitting a shape no project collects. Counting files is not a property and is
// not the argument: an earlier version of this comment claimed the globs "collect
// exactly the file set the previous default-glob version collected" on the
// strength of 8 + 3 = 11, which is arithmetic about today's tree, not about what
// the globs admit.
//
// A project whose glob matches nothing is reported as PASSING by vitest 4.1.11,
// whatever `passWithNoTests` says (measured), so neither project can raise the
// alarm itself. That job belongs to `vitest-project-globs.unit.test.ts` (files on
// disk vs the globs) and `vitest-resolved-budgets.integration.test.ts` (this
// delegation and the budgets it carries). Deleting the `projects` block below
// turns both red.
//
// The skip gate is armed in THREE places, from one allowlist
// (`vitest.skip-allowlist.ts`): here for the bare `vitest run`, and in each
// scoped config for `test:unit` / `test:integration` / `test:all` /
// `quality:local`, which declare their own reporters because a root reporter
// cannot reach a run that never loads this file. Reporters are a root-only
// option, so when the scoped configs are loaded as PROJECTS the reporter below is
// the one that runs.
//
// `coverage`, unlike `reporters`, has no root-level home in the scoped configs
// once they are projects, which made `vitest run --coverage` here die on a
// missing `@vitest/coverage-v8` instead of measuring anything. The provider is
// declared below for that path; the 90 % thresholds stay in
// `vitest.unit.config.ts`, where `pnpm test:unit` enforces them
// against the unit scope alone — a whole-run number would count files the
// integration suite exercises through a spawned process, which istanbul cannot
// see.
export default defineConfig({
  test: {
    reporters: ['default', new NoUnexpectedSkips({ allow: ALLOWED_SKIPS })],
    coverage: { provider: 'istanbul' },
    projects: [
      { extends: './vitest.unit.config.ts', test: { name: 'unit' } },
      { extends: './vitest.integration.config.ts', test: { name: 'integration' } },
    ],
  },
});
