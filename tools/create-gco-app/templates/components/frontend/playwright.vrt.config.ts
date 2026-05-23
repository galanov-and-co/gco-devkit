import {
  createBaseConfig,
  createReporters,
  desktopChromium,
  mobileChromium,
  TIMEOUTS,
} from '@galanov-and-co/config-playwright';
import { defineConfig, devices } from '@playwright/test';

/**
 * Visual Regression Testing (VRT) Configuration for Playwright
 *
 * This config is specifically designed for page-level visual regression testing.
 * It runs tests against the built site on both desktop and mobile viewports.
 */

const PREVIEW_PORT = 4321;
const PREVIEW_URL = process.env['PREVIEW_URL'] || `http://localhost:${PREVIEW_PORT}`;

// noinspection JSUnusedGlobalSymbols
export default defineConfig({
  // Test matching pattern - filename-based discovery
  testMatch: '**/*.vrt.test.{ts,js}',

  // Global timeout settings
  timeout: TIMEOUTS.vrtTest,
  expect: {
    timeout: TIMEOUTS.expect,
  },

  // Fail the build on CI if any tests are skipped
  forbidOnly: !!process.env['CI'],

  // Never auto-create snapshots: a missing baseline must hard-fail the run.
  // `vrt:update` overrides this with the `--update-snapshots` CLI flag, the
  // only path allowed to write baselines.
  updateSnapshots: 'none',

  // Retry on CI, but not locally for faster feedback
  retries: process.env['CI'] ? 2 : 0,

  // Run tests in parallel, but limit workers to avoid overwhelming CI
  workers: process.env['CI'] ? 2 : undefined,

  // Reporter configuration - HTML report for detailed visual diffs
  reporter: createReporters('vrt'),

  // Configure output directories
  outputDir: '.vrt/test-artifacts',

  // Global test configuration
  use: {
    ...createBaseConfig(PREVIEW_URL),

    // Stable browser settings for consistent screenshots
    colorScheme: 'light',
  },

  // Test projects - different viewport configurations
  projects: [desktopChromium(devices), mobileChromium(devices)],

  // Web server configuration - only start if we're using localhost
  webServer: PREVIEW_URL.includes('localhost')
    ? {
        command: 'pnpm preview',
        port: PREVIEW_PORT,
        timeout: 120000,
        reuseExistingServer: !process.env['CI'],
      }
    : undefined,
});
