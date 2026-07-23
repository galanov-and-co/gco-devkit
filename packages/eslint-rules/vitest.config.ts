import { NoUnexpectedSkips } from '@galanov-and-co/vitest-no-skips';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/**/*.test.{ts,js}'],
    testTimeout: 10000,
    globals: true,
    reporters: ['default', new NoUnexpectedSkips()],
  },
});
