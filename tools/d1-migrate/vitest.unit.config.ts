import { NoUnexpectedSkips } from '@galanov-and-co/vitest-no-skips';
import { defineConfig } from 'vitest/config';

// The generate and D1 tests spawn drizzle-kit and wrangler, which take seconds a run on a fleet slot.
export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    testTimeout: 120000,
    hookTimeout: 120000,
    reporters: ['default', new NoUnexpectedSkips()],
  },
});
