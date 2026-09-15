import { NoUnexpectedSkips } from '@galanov-and-co/vitest-no-skips';
import { defineConfig } from 'vitest/config';

// No integration tests exist until Phase 2 wires the two backends —
// `passWithNoTests` keeps `test:integration` (and therefore `quality:local`)
// green in the meantime; `fileParallelism: false` mirrors openapi-toolkit
// because the vendor CLIs Phase 2 probes cannot run two turns at once.
export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/**/*.integration.test.ts'],
    passWithNoTests: true,
    testTimeout: 60_000,
    fileParallelism: false,
    reporters: ['default', new NoUnexpectedSkips()],
  },
});
