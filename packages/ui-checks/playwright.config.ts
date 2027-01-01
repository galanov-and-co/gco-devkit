import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: 'tests',
  testMatch: '*.e2e.test.ts',
  globalSetup: '../../test-temp-folder.mjs',
  outputDir: 'tests/.runs',
  fullyParallel: true,
  forbidOnly: true,
  workers: 2,
  timeout: 60_000,
  reporter: 'list',
});
