import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['**/*.unit.test.ts'],
    passWithNoTests: true,
    testTimeout: 10000,
    coverage: {
      provider: 'istanbul',
      thresholds: {
        lines: 90,
        functions: 90,
        branches: 90,
        statements: 90,
      },
    },
  },
});
