import { defineConfig } from 'vitest/config';

import { createFrontendTestConfig } from './tests/helpers/vitest-helpers';

// noinspection JSUnusedGlobalSymbols
export default defineConfig(
  createFrontendTestConfig({
    include: ['**/*.unit.test.{ts,tsx,js,jsx}'],
    setupFiles: ['./vitest.unit.setup.ts'],
    reportsDirectory: './.unit-tests',
    coverageThresholds: { branches: 90, functions: 90, lines: 90, statements: 90 },
    coverageExclude: [
      'src/pages/og/**/*', // OG route is configuration-only, logic tested separately
      'src/og/endpoints/**/*', // OG endpoints are Astro route handlers, logic tested via shared modules
      'src/config/modes/**/*', // Mode fragments are config-only objects, validated by tsc
      'src/config/frontend-mode.ts', // Single-line re-export, validated by tsc
      'src/architecture.unit.test.ts', // Architecture fitness test — not production code
      'src/config/templates/**/*', // Non-JS config templates (wrangler.template.toml) — not coverable
      'src/generated/**/*', // Generated clients — no logic to cover; tested via integration tests
      'scripts/**/*.test.{ts,js}',
      'scripts/**/*.spec.{ts,js}',
    ],
  }),
);
