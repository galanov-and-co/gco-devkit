import { defineConfig } from 'vitest/config';

import { createFrontendTestConfig } from './tests/helpers/vitest-helpers';

// noinspection JSUnusedGlobalSymbols
export default defineConfig(
  createFrontendTestConfig({
    include: ['**/*.integration.test.{ts,tsx,js,jsx}'],
    setupFiles: ['./vitest.integration.setup.ts'],
    reportsDirectory: './.integration-tests',
    testTimeout: 15000,
    coverageExclude: ['tests/**/*'], // Don't include test files in coverage
  }),
);
