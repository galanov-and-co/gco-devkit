const base = require('./jest.base.config.cjs');

/**
 * Unit project: `*.unit.test.{ts,tsx}`. Coverage is scoped to the logic layers
 * (`src/modules/**` + `src/utils/**`, `portfolio/rules/mobile/testing.md` §3) — Expo Router routes under
 * `app/`, theme tokens, and generated code are intentionally out of the gate,
 * mirroring the frontend precedent of measuring coverage only where unit tests
 * are meaningful rather than gaming a global number.
 * @type {import('jest').Config}
 */
module.exports = {
  ...base,
  displayName: 'unit',
  testMatch: ['<rootDir>/**/*.unit.test.{ts,tsx}'],
  collectCoverageFrom: [
    'src/modules/**/*.{ts,tsx}',
    'src/utils/**/*.{ts,tsx}',
    '!src/**/*.test.{ts,tsx}',
    '!src/**/*.d.ts',
    // Written by `gco-i18n sync`: a `switch` per language, not logic of the app's.
    '!src/utils/i18n/{catalogs,intl-data,locales}.ts',
  ],
  coverageDirectory: '<rootDir>/coverage',
  coverageThreshold: {
    global: { branches: 90, functions: 90, lines: 90, statements: 90 },
  },
};
