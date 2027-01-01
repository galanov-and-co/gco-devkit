import { NoUnexpectedSkips } from '@galanov-and-co/vitest-no-skips';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    testTimeout: 30000,
    globalSetup: ['../../test-temp-folder.mjs'],
    reporters: ['default', new NoUnexpectedSkips()],
  },
});
