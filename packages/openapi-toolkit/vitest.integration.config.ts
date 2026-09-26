import { NoUnexpectedSkips } from '@galanov-and-co/vitest-no-skips';
import { defineConfig } from 'vitest/config';

import { ALLOWED_SKIPS } from './vitest.skip-allowlist.js';

// The out-of-process scope: every file here spawns a real binary —
// `openapi-build` (redocly lint → clean → bundle), `tsc`, `tsx` + orval.
//
// THE RULE, per test rather than per config: the budget enclosing a test (or a
// hook) must be at least the sum of the `spawnSync` timeouts its body can reach,
// or vitest kills the test first and the useful diagnostic — the spawn's own
// ETIMEDOUT with the binary's stdout/stderr attached — is never the one you get.
// 60 s covers a single 60 s spawn; the cases that spawn TWICE carry their own
// `it(name, fn, timeout)` sized to their sum
// (`build-zero-spec.integration.test.ts`, 2 × 60 s → 120 s), and the `tsc` spawns
// in `workers-strict-gen-fixture.integration.test.ts` are bounded at 30 s each so
// this 60 s stays strictly larger than the sum. Where the two are EQUAL — the
// single-spawn cases, and `client-codegen.integration.test.ts`'s `beforeAll`,
// whose 60 s `tsx` spawn sits inside this 60 s `hookTimeout` after a mkdtemp and
// three writes — the inner timeout is reached no earlier than vitest's, which is
// the known cost of keeping the config number at 60 s. Raising either number is
// not the fix; sizing the enclosing budget from the test's own spawns is.
// `vitest-resolved-budgets.integration.test.ts` reads these back from a real
// vitest resolution, and `hookTimeout` is what keeps that `beforeAll` from being
// cut at vitest's 10 s hook default in either path.
//
// `fileParallelism: false` does NOT only serialise this scope: measured, a
// project that sets it serialises the whole run, so the `unit` project stops
// overlapping this one too (probe of 3 unit files × 4 s + 3 integration × 2 s on
// 10 cores: 10.27 s, against 4.13 s for the same wiring without this line; on the
// real suite 4.17–4.43 s against 3.21–3.63 s). Kept deliberately — these
// builds contend for CPU, temp dirs and the toolkit's own `tmp/` directory, and
// #590 was a contention failure — at a cost that is a second today and grows with
// the unit suite.
//
// The heavy shapes `local/test-filename-pattern` admits but this package does not
// use yet — `*.e2e.test.*`, `*.vrt.test.*` — are collected HERE rather than by
// nothing: they spawn by definition, so this scope's budgets are the ones they
// want, and an empty extra project would have been silently green.
export default defineConfig({
  test: {
    include: ['**/*.integration.test.{ts,js}', '**/*.e2e.test.{ts,js}', '**/*.vrt.test.{ts,js}'],
    testTimeout: 60_000,
    hookTimeout: 60_000,
    fileParallelism: false,
    reporters: ['default', new NoUnexpectedSkips({ allow: ALLOWED_SKIPS })],
  },
});
