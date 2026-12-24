const base = require('./jest.base.config.cjs');

/**
 * Integration project: `*.integration.test.{ts,tsx}`. MSW (`@msw/react-native`)
 * intercepts network calls; its server lifecycle is wired in the setup file.
 * No coverage gate — integration tests prove wiring, not line coverage.
 * @type {import('jest').Config}
 */
module.exports = {
  ...base,
  displayName: 'integration',
  testMatch: ['<rootDir>/**/*.integration.test.{ts,tsx}'],
  setupFilesAfterEnv: ['<rootDir>/tests/setup/msw.setup.ts'],
};
