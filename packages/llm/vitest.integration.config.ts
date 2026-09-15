import { NoUnexpectedSkips } from '@galanov-and-co/vitest-no-skips';
import { defineConfig } from 'vitest/config';

// `passWithNoTests` keeps `test:integration` (and therefore `quality:local`)
// green when `LLM_PROBE` is unset — the only case that runs without it, since
// `probes.integration.test.ts` is the sole file matching `include` and its
// entire suite is `describe.skipIf(!LLM_PROBE)`-gated (below).
// `fileParallelism: false` mirrors openapi-toolkit because the vendor CLIs
// Phase 2's probes spawn cannot run two turns at once.
//
// Allowlist: `probes.integration.test.ts`'s `describe.skipIf(!process.env
// .LLM_PROBE)` legitimately skips every probe when the flag is unset (the
// case in `test:integration`, CI, and every unit-test run) — phase-2-llm-
// backends.md: "Probes never run in `test:unit`". Keyed on file AND fullName
// so a future, un-gated skip in that same file still fails the run.
export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/**/*.integration.test.ts'],
    passWithNoTests: true,
    testTimeout: 60_000,
    fileParallelism: false,
    reporters: [
      'default',
      new NoUnexpectedSkips({
        allow: [
          {
            file: '**/probes.integration.test.ts',
            fullName: 'llm vendor probes (gated by LLM_PROBE=1)*',
          },
        ],
      }),
    ],
  },
});
