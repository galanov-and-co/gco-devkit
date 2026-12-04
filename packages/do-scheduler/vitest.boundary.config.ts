import { NoUnexpectedSkips } from '@galanov-and-co/vitest-no-skips';
import { defineConfig } from 'vitest/config';

/**
 * The bundle boundary (test/boundary/), in Node: it bundles the package with esbuild and reads the result, so it needs
 * no Worker. It imports none of `src/` at run time; the workerd suite measures coverage.
 */
export default defineConfig({
  test: {
    environment: 'node',
    include: ['test/boundary/**/*.unit.test.ts'],
    passWithNoTests: false,
    testTimeout: 30_000,
    reporters: ['default', new NoUnexpectedSkips()],
  },
});
