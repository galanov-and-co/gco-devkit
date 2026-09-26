import { NoUnexpectedSkips } from '@galanov-and-co/vitest-no-skips';
import { defineConfig } from 'vitest/config';

// The config a bare `vitest` reaches: the `test` script CI runs
// (`pnpm -r --if-present run test`, devkit-ci.yml) and `test:watch`.
//
// It delegates to the SAME two scoped configs `test:all` — and therefore
// `quality:local` — runs, so every budget in the CI path has exactly one source:
// `vitest.integration.config.ts` (60 s test / 60 s hook, files serial) for the
// `*.integration.test.ts` files that spawn real builds, and
// `vitest.unit.config.ts` (10 s) for the unit files, whose tight hang detection
// a blanket 60 s here would have thrown away. Before this delegation existed
// this config set neither, so CI ran the integration files at vitest's 5000 ms
// default, file-parallel, while `quality:local` ran them at 60 s serial —
// `build-zero-spec.integration.test.ts`'s two-build `--check` cases (two
// `spawnSync`es whose OWN timeout is 60000 ms) timed out on a loaded runner and
// passed locally (gco-devkit#590).
//
// The two `include` globs together collect exactly the file set the previous
// default-glob version collected (`vitest list --filesOnly`: 8 + 3 = the same
// 11 files), so which files run is unchanged; only their budgets are.
//
// Allowlist: `client-codegen.integration.test.ts`'s `describe.skipIf(
// !OPENAPI_DIST_AVAILABLE)` legitimately skips 11 env-gated tests when the
// consuming project's openapi dist is absent (the case in gco-devkit itself).
// Keyed on file AND fullName so a future, un-gated skip in that same file
// still fails the run. Declared once, here, for both projects.
export default defineConfig({
  test: {
    reporters: [
      'default',
      new NoUnexpectedSkips({
        allow: [
          {
            file: '**/client-codegen.integration.test.ts',
            fullName: 'client codegen integration — generated files*',
          },
        ],
      }),
    ],
    projects: [
      { extends: './vitest.unit.config.ts', test: { name: 'unit' } },
      { extends: './vitest.integration.config.ts', test: { name: 'integration' } },
    ],
  },
});
