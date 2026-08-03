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
    // pure logic (`seo.ts`, `og-image-options.ts`), `src/og/shared/**` the OG
    // key-mapping + build-time invariant (`resolve-page-key.ts`, `assert-page-meta.ts`),
    // and `src/i18n/**` the locale derivations both of those depend on (the
    // declared-locale module and the base-aware Paraglide URL patterns).
    // A broad `src/**` would pull OG-rendering / config wiring into the 90% gate (no
    // unit tests by design) and trip istanbul's vitest-4 uncovered-pass double-instrument.
    coverageInclude: ['src/utils/**/*', 'src/og/shared/**/*', 'src/i18n/**/*'],
    coverageExclude: [
      'src/generated/**/*', // Generated clients — tested via integration tests
      // OG-rendering wiring — satori template, bundled fonts, config constants, and
      // origin resolution — exercised by integration/e2e, not unit-coverable in jsdom.
      'src/og/shared/og-config.ts',
      'src/og/shared/og-fonts.ts',
      'src/og/shared/og-template.ts',
      'src/og/shared/resolve-site-origin.ts',
      'src/**/*.test.ts',
      'src/**/*.test.tsx',
    ],
  }),
);
