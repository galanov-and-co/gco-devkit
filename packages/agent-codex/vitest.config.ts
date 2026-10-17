import { NoUnexpectedSkips } from '@galanov-and-co/vitest-no-skips';
import { defineConfig } from 'vitest/config';

import { coreAlias, recordingsEnv } from './vitest.core.js';

// Unit, replay-contract and integration tests. `tests/live/**` reaches the real vendor and runs only under
// `vitest.live.config.ts` (`pnpm test:live`). `passWithNoTests: false`: a single-file run whose path matches nothing
// exits 1 instead of passing with no test. A single-file run adds `--coverage.enabled=false`, since the global
// thresholds would measure only the files it imports.
export default defineConfig({
  resolve: { alias: coreAlias },
  test: {
    environment: 'node',
    env: recordingsEnv,
    include: ['tests/**/*.test.ts'],
    exclude: ['tests/live/**', 'node_modules/**'],
    passWithNoTests: false,
    testTimeout: 10_000,
    reporters: ['default', new NoUnexpectedSkips()],
    coverage: {
      enabled: true,
      provider: 'istanbul',
      include: ['src/**/*.ts'],
      // Types generated from the pinned Codex binary (D14): no code to cover.
      exclude: ['src/protocol/**'],
      thresholds: {
        lines: 90,
        functions: 90,
        branches: 90,
        statements: 90,
      },
    },
  },
});
