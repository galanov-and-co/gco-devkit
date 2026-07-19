import { defineConfig } from 'vitest/config';

import { createFrontendTestConfig } from './tests/helpers/vitest-helpers';

// noinspection JSUnusedGlobalSymbols
export default defineConfig(
  createFrontendTestConfig({
    include: ['**/*.unit.test.{ts,tsx,js,jsx}'],
    setupFiles: ['./vitest.unit.setup.ts'],
    reportsDirectory: './.unit-tests',
    coverageThresholds: { branches: 90, functions: 90, lines: 90, statements: 90 },
    // Measure the unit-tested production tree only — `src/utils/**` carries the
    // pure logic with unit coverage (`seo.ts`, `og-image-options.ts`). A broad
    // `src/**` would pull OG-rendering / config wiring into the 90% gate (no unit
    // tests by design) and trip istanbul's vitest-4 uncovered-pass double-instrument.
    coverageInclude: ['src/utils/**/*'],
    coverageExclude: [
      'src/generated/**/*', // Generated clients — tested via integration tests
      'src/**/*.test.ts',
      'src/**/*.test.tsx',
    ],
  }),
);
