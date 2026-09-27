import { NoUnexpectedSkips } from '@galanov-and-co/vitest-no-skips';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['src/**/*.unit.test.ts', 'test/**/*.integration.test.ts'],
    globals: true,
    reporters: ['default', new NoUnexpectedSkips()],
  },
});
