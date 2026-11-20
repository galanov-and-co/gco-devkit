import {
  createBaseConfig,
  createReporters,
  desktopChromium,
  mobileChromium,
  TIMEOUTS,
} from '@galanov-and-co/config-playwright';
import { defineConfig, devices } from '@playwright/test';

import { OFFER_DISMISSED_STATE_FILE } from './helpers/offer-dismissed.js';

/**
 * Root-level Full-Stack E2E Configuration for Playwright
 *
 * This config runs end-to-end tests that exercise the complete request path:
 * browser -> Traefik -> Astro website / Go API -> Postgres database.
 *
 * Port Discovery Flow:
 * 1. Docker Compose is started externally: `pnpm stack:up` or `docker compose up`
 * 2. globalSetup (playwright.global-setup.ts) loads .env from the repo root via dotenv
 * 3. globalSetup reads HOST_PORT (default 3000) — single Traefik entrypoint
 * 4. globalSetup sets BASE_URL environment variable and writes .e2e/offer-dismissed.state.json
 * 5. baseURL is read from BASE_URL in each test worker
 *
 * For local development: run `pnpm stack:up` in a separate terminal, then run tests.
 * Port overrides are configured via .env at the repo root (see .env.example).
 */

// baseURL is resolved from BASE_URL set by globalSetup.
// At config evaluation in the main process BASE_URL may be unset or another tool's
// (a Vitest worker passes `/`); only the workers' evaluation, after globalSetup, is used.
// HOST_PORT default matches Docker Compose and .env.example default.
const baseURL = process.env['BASE_URL'] ?? `http://localhost:${process.env['HOST_PORT'] ?? '3000'}`;

// noinspection JSUnusedGlobalSymbols
export default defineConfig({
  // Test matching pattern — filename-based discovery (matches website convention)
  testMatch: '**/*.e2e.test.ts',

  // Global timeout settings (longer for full-stack flows)
  timeout: TIMEOUTS.e2eTest, // 60 seconds for complete user journeys
  expect: {
    timeout: 15_000, // 15 seconds for assertions with network waits
  },

  // Run tests within each file in parallel — isolation is via separate users/sessions per test,
  // not sequential execution. The stack launches once and is never restarted between tests.
  fullyParallel: true,

  // Fail the build on CI if any tests are skipped
  forbidOnly: !!process.env['CI'],

  // Retry on CI for flaky network/timing issues
  retries: process.env['CI'] ? 2 : 0,

  // Multiple workers for parallel execution
  workers: process.env['CI'] ? 4 : 2,

  // Reporter configuration
  reporter: createReporters('e2e'),

  // Configure output directories
  outputDir: '.e2e/test-artifacts',

  // Global test configuration
  use: {
    ...createBaseConfig(baseURL),

    // The website's suggestion line dismissed for every test not about it: global setup writes the file for the
    // stack's address (`helpers/offer-dismissed.ts`).
    storageState: OFFER_DISMISSED_STATE_FILE,

    // Network and timing settings for full-stack reliability
    actionTimeout: 15_000, // 15 seconds for user actions
    navigationTimeout: TIMEOUTS.navigation, // 30 seconds for page navigation

    // Don't ignore HTTPS errors (realistic browser behavior)
    ignoreHTTPSErrors: false,
  },

  // Desktop and mobile Chromium — full-stack tests cover both form factors
  projects: [desktopChromium(devices), mobileChromium(devices)],

  // Global setup: reads .env from repo root via dotenv, sets BASE_URL and writes .e2e/offer-dismissed.state.json.
  // Docker Compose must be running externally before tests start.
  globalSetup: './playwright.global-setup.ts',

  // Test metadata for filtering
  metadata: {
    testType: 'full-stack-e2e',
    browser: 'chromium',
  },
});
