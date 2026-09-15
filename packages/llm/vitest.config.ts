import { NoUnexpectedSkips } from '@galanov-and-co/vitest-no-skips';
import { defineConfig } from 'vitest/config';

// The bare `vitest run` uses vitest's default glob, which picks up
// `tests/probes.integration.test.ts` alongside the unit tests (unlike
// `vitest.unit.config.ts`/`vitest.integration.config.ts`, this config sets
// no `include`). That file's whole suite is `describe.skipIf(!LLM_PROBE)`
// (phase-2-llm-backends.md: "Probes never run in `test:unit`"), so a bare
// `vitest run` with `LLM_PROBE` unset — the common case, e.g. an editor's
// default test runner — would otherwise fail on an "unexpected skip" this
// gate cannot tell apart from a real regression. Mirrors the same allowlist
// entry `vitest.integration.config.ts` carries, for the same reason.
export default defineConfig({
  test: {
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
