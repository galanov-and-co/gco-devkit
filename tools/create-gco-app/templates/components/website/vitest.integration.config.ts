import { defineConfig } from 'vitest/config';

import { createWebsiteTestConfig } from './tests/helpers/vitest-helpers.ts';

// noinspection JSUnusedGlobalSymbols
export default defineConfig(
  createWebsiteTestConfig({
    include: ['**/*.integration.test.{ts,tsx,js,jsx}'],
    setupFiles: ['./vitest.integration.setup.ts'],
    reportsDirectory: './.integration-tests',
    testTimeout: 15000,
    coverageExclude: ['tests/**/*'], // Don't include test files in coverage
  }),
);
