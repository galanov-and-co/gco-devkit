import { defineConfig } from 'vitest/config';

import { createWebsiteTestConfig } from './tests/helpers/vitest-helpers.ts';

// noinspection JSUnusedGlobalSymbols
export default defineConfig(
  createWebsiteTestConfig({
    include: ['**/*.unit.test.{ts,tsx,js,jsx}'],
    setupFiles: ['./vitest.unit.setup.ts'],
    reportsDirectory: './.unit-tests',
    coverageThresholds: { branches: 90, functions: 90, lines: 90, statements: 90 },
    // Measure the unit-tested production tree only — `src/utils/**` carries the
    // pure logic (`seo.ts`), `src/og/shared/**` the build-time invariant
    // (`assert-page-meta.ts`), and `src/i18n/**` the language derivations.
    // A broad `src/**` would pull OG-rendering / config wiring into the 90% gate (no
    // unit tests by design) and trip istanbul's vitest-4 uncovered-pass double-instrument.
    coverageInclude: ['src/utils/**/*', 'src/og/shared/**/*', 'src/i18n/**/*'],
    coverageExclude: [
      'src/generated/**/*', // Generated clients — tested via integration tests
      // OG-rendering wiring — satori template, config constants, and origin
      // resolution — exercised by integration/e2e, not unit-coverable in jsdom.
      'src/og/shared/og-config.ts',
      'src/og/shared/og-template.ts',
      'src/og/shared/resolve-site-origin.ts',
      // What `gco-i18n sync` writes, and the server `t` that reads its built catalogs: the build and its
      // built-output tests (`tests/build/`) exercise them.
      'src/i18n/locales.ts',
      'src/i18n/astro-i18n.ts',
      'src/i18n/picker-table.ts',
      'src/i18n/intl/**/*',
      'src/i18n/server-t.ts',
      'src/i18n/server-t/**/*',
      'src/**/*.test.ts',
      'src/**/*.test.tsx',
    ],
  }),
);
