import { NoUnexpectedSkips } from '@galanov-and-co/vitest-no-skips';
import { defineConfig } from 'vitest/config';

// Unit files keep vitest's default test timeout; each integration file sets its own.
export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    hookTimeout: 120000,
    reporters: ['default', new NoUnexpectedSkips()],
  },
});
