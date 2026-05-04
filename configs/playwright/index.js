/**
 * Shared Playwright Configuration
 *
 * Provides composable Playwright configuration constants and factories for
 * E2E and VRT test suites across the monorepo. Consuming configs extend these
 * presets rather than duplicating values.
 */

// ---------------------------------------------------------------------------
// Viewport Presets
// ---------------------------------------------------------------------------

/**
 * Standard desktop viewport: 1280x800.
 * Matches the most common laptop/desktop breakpoint used in the project.
 */
export const VIEWPORT_DESKTOP = { width: 1280, height: 800 };

/**
 * Standard mobile viewport: 390x844.
 * Matches iPhone 14 / Pixel 7 form factor used for mobile E2E and VRT.
 */
export const VIEWPORT_MOBILE = { width: 390, height: 844 };

// ---------------------------------------------------------------------------
// Timeout Defaults
// ---------------------------------------------------------------------------

/**
 * Timeout defaults keyed by test suite type.
 * E2E tests allow longer timeouts for full user journeys.
 * VRT tests are shorter — no network-heavy interactions expected.
 */
export const TIMEOUTS = {
  /** Full test timeout for E2E user journeys (ms) */
  e2eTest: 60_000,
  /** Full test timeout for VRT screenshot captures (ms) */
  vrtTest: 30_000,
  /** Assertion timeout shared across both suites (ms) */
  expect: 10_000,
  /** Action timeout (click, fill, etc.) shared across both suites (ms) */
  action: 10_000,
  /** Navigation timeout for page.goto() calls in E2E (ms) */
  navigation: 30_000,
};

// ---------------------------------------------------------------------------
// Reporter Pattern Factory
// ---------------------------------------------------------------------------

/**
 * Creates the standard reporter configuration for a given suite.
 *
 * @param {string} suiteName - Short suite identifier used in output folder names (e.g., 'e2e', 'vrt')
 * @returns {import('@playwright/test').ReporterDescription[]} Reporter array
 */
export function createReporters(suiteName) {
  return [
    ['html', { outputFolder: `.${suiteName}/html-report`, open: 'never' }],
    ['list'],
  ];
}

// ---------------------------------------------------------------------------
// Base Config Factory
// ---------------------------------------------------------------------------

/**
 * Creates a partial Playwright config with shared settings.
 * Consuming configs spread this into their own `defineConfig()` call and
 * add suite-specific properties (testMatch, timeout, reporter, projects,
 * webServer, etc.).
 *
 * @param {string} baseURL - Base URL for all tests in the suite
 * @returns {import('@playwright/test').PlaywrightTestOptions & import('@playwright/test').TestProject} Partial use config
 */
export function createBaseConfig(baseURL) {
  return {
    locale: 'en-US',
    timezoneId: 'UTC',
    actionTimeout: TIMEOUTS.action,
    screenshot: 'only-on-failure',
    video: 'retain-on-failure',
    trace: 'retain-on-failure',
    baseURL,
  };
}

// ---------------------------------------------------------------------------
// Project Preset Factories
// ---------------------------------------------------------------------------

/**
 * Returns a Playwright project configuration for desktop Chromium.
 * Spreads `devices['Desktop Chrome']` and overrides with the shared desktop viewport.
 *
 * @param {Record<string, import('@playwright/test').DeviceDescriptor>} devices - The `devices` map from `@playwright/test`
 * @param {Partial<import('@playwright/test').PlaywrightTestOptions>} [overrides] - Optional per-project overrides
 * @returns {import('@playwright/test').Project} Playwright project object
 */
export function desktopChromium(devices, overrides = {}) {
  return {
    name: 'chromium-desktop',
    use: {
      ...devices['Desktop Chrome'],
      viewport: VIEWPORT_DESKTOP,
      ...overrides,
    },
  };
}

/**
 * Returns a Playwright project configuration for mobile Chromium.
 * Spreads `devices['Pixel 7']` and overrides with the shared mobile viewport.
 * Enables touch events and mobile mode by default.
 *
 * @param {Record<string, import('@playwright/test').DeviceDescriptor>} devices - The `devices` map from `@playwright/test`
 * @param {Partial<import('@playwright/test').PlaywrightTestOptions>} [overrides] - Optional per-project overrides
 * @returns {import('@playwright/test').Project} Playwright project object
 */
export function mobileChromium(devices, overrides = {}) {
  return {
    name: 'chromium-mobile',
    use: {
      ...devices['Pixel 7'],
      viewport: VIEWPORT_MOBILE,
      // `hasTouch` and `isMobile` are already set to `true` by the 'Pixel 7'
      // device descriptor. They are kept explicit here so callers can read the
      // intent of this preset without inspecting the Playwright device registry.
      hasTouch: true,
      isMobile: true,
      ...overrides,
    },
  };
}
