/**
 * Type definitions for @galanov-and-co/config-playwright
 */

import type {
  DeviceDescriptor,
  PlaywrightTestOptions,
  Project,
  ReporterDescription,
} from '@playwright/test';

// ---------------------------------------------------------------------------
// Viewport Presets
// ---------------------------------------------------------------------------

/** Standard desktop viewport: 1280x800. */
export declare const VIEWPORT_DESKTOP: { readonly width: 1280; readonly height: 800 };

/** Standard mobile viewport: 390x844. */
export declare const VIEWPORT_MOBILE: { readonly width: 390; readonly height: 844 };

// ---------------------------------------------------------------------------
// Timeout Defaults
// ---------------------------------------------------------------------------

/** Timeout defaults keyed by test suite type (all values in milliseconds). */
export declare const TIMEOUTS: {
  /** Full test timeout for E2E user journeys */
  readonly e2eTest: 60000;
  /** Full test timeout for VRT screenshot captures */
  readonly vrtTest: 30000;
  /** Assertion timeout shared across both suites */
  readonly expect: 10000;
  /** Action timeout shared across both suites */
  readonly action: 10000;
  /** Navigation timeout for page.goto() calls in E2E */
  readonly navigation: 30000;
};

// ---------------------------------------------------------------------------
// Reporter Pattern Factory
// ---------------------------------------------------------------------------

/**
 * Creates the standard reporter configuration for a given suite.
 *
 * @param suiteName - Short suite identifier used in output folder names (e.g., 'e2e', 'vrt')
 */
export declare function createReporters(suiteName: string): ReporterDescription[];

// ---------------------------------------------------------------------------
// Base Config Factory
// ---------------------------------------------------------------------------

/** Shared Playwright `use` settings returned by `createBaseConfig`. */
export interface BaseConfig {
  locale: string;
  timezoneId: string;
  actionTimeout: number;
  screenshot: PlaywrightTestOptions['screenshot'];
  video: PlaywrightTestOptions['video'];
  trace: PlaywrightTestOptions['trace'];
  baseURL: string;
}

/**
 * Creates a partial Playwright `use` config with shared settings.
 * Spread the result into the `use` block of `defineConfig()`.
 *
 * @param baseURL - Base URL for all tests in the suite
 */
export declare function createBaseConfig(baseURL: string): BaseConfig;

// ---------------------------------------------------------------------------
// Project Preset Factories
// ---------------------------------------------------------------------------

/**
 * Returns a Playwright project configuration for desktop Chromium.
 *
 * @param devices - The `devices` map from `@playwright/test`
 * @param overrides - Optional per-project `use` overrides
 */
export declare function desktopChromium(
  devices: Record<string, DeviceDescriptor>,
  overrides?: Partial<PlaywrightTestOptions>,
): Project;

/**
 * Returns a Playwright project configuration for mobile Chromium (Pixel 7).
 * Enables `hasTouch` and `isMobile` by default.
 *
 * @param devices - The `devices` map from `@playwright/test`
 * @param overrides - Optional per-project `use` overrides
 */
export declare function mobileChromium(
  devices: Record<string, DeviceDescriptor>,
  overrides?: Partial<PlaywrightTestOptions>,
): Project;
