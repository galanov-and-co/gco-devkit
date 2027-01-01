import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['src/**/*.unit.test.ts'],
    testTimeout: 30_000,
    globalSetup: ['../../test-temp-folder.mjs'],
  },
});
