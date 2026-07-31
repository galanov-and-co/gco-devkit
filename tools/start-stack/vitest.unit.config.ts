import { NoUnexpectedSkips } from '@galanov-and-co/vitest-no-skips';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/**/*.unit.test.ts'],
    testTimeout: 10000,
    reporters: ['default', new NoUnexpectedSkips()],
  },
});
