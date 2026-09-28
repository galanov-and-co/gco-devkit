import { NoUnexpectedSkips } from '@galanov-and-co/vitest-no-skips';
import { defineConfig } from 'vitest/config';

/**
 * The registry's engine columns probed live (`test/registry/registry.engines.test.ts`). Kept out of `pnpm test`
 * because it needs `probe-engines/` installed and three browsers downloaded; CI runs it in its own job.
 */
export default defineConfig({
  test: {
    environment: 'node',
    include: ['test/**/*.engines.test.ts'],
    globals: true,
    reporters: ['default', new NoUnexpectedSkips()],
  },
});
