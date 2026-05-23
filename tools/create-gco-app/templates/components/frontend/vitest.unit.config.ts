import { defineConfig } from 'vitest/config';

import { createFrontendTestConfig } from './tests/helpers/vitest-helpers';

// noinspection JSUnusedGlobalSymbols
export default defineConfig(
  createFrontendTestConfig({
    include: ['**/*.unit.test.{ts,tsx,js,jsx}'],
    setupFiles: ['./vitest.unit.setup.ts'],
    reportsDirectory: './.unit-tests',
    coverageThresholds: { branches: 90, functions: 90, lines: 90, statements: 90 },
    // Measure the unit-tested production tree only — `src/utils/**` carries
    // the pure logic with unit coverage (`seo.ts`). A broad `src/**` would
    // pull OG-rendering / config wiring into the 90% gate (no unit tests by
    // design) and trip istanbul's vitest-4 uncovered-pass double-instrument.
    coverageInclude: ['src/utils/**/*'],
    coverageExclude: [
      // `og-image-options.ts` is OG-metadata wiring for the satori pipeline —
      // exercised by integration / e2e with the rest of the OG modules, not
      // unit-coverable in jsdom. (`src/utils/seo.ts` IS unit-covered.)
      'src/utils/og-image-options.ts',
      'src/generated/**/*', // Generated clients — tested via integration tests
      'src/**/*.test.ts',
      'src/**/*.test.tsx',
    ],
  }),
);
