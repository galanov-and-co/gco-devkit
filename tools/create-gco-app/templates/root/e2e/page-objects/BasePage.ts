import { expect } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';

/**
 * Base Page Object Model for root-level full-stack E2E tests.
 *
 * Provides common functionality for all page objects:
 * - Navigation helpers
 * - Wait utilities
 * - Common assertions
 * - Error handling patterns
 *
 * Full-stack tests use `domcontentloaded` instead of `networkidle` because the
 * stack has long-lived connections (WebSocket for HMR, API polling) that prevent
 * `networkidle` from resolving reliably.
 */
export abstract class BasePage {
  readonly page: Page;

  protected constructor(page: Page) {
    this.page = page;
  }

  /**
   * Navigate to a specific URL and wait for the page to be ready.
   */
  async goto(url: string): Promise<void> {
    await this.page.goto(url);
    await this.waitForPageReady();
  }

  /**
   * Wait for the page to be in a stable state for testing.
   */
  async waitForPageReady(): Promise<void> {
    await this.page.waitForLoadState('domcontentloaded');
  }

  /**
   * Get the page title for verification.
   */
  async getPageTitle(): Promise<string> {
    return this.page.title();
  }

  /**
   * Assert that the current URL matches the expected path or pattern.
   */
  assertCurrentUrl(expectedPath: string | RegExp): void {
    if (typeof expectedPath === 'string') {
      expect(this.page.url()).toContain(expectedPath);
    } else {
      expect(this.page.url()).toMatch(expectedPath);
    }
  }

  /**
   * Wait for an element to be visible.
   */
  async waitForElement(locator: Locator): Promise<void> {
    await expect(locator).toBeVisible();
  }

  /**
   * Click an element with proper waiting.
   */
  async clickElement(locator: Locator): Promise<void> {
    await expect(locator).toBeVisible();
    await expect(locator).toBeEnabled();
    await locator.click();
  }

  /**
   * Fill a form field with proper validation.
   */
  async fillField(locator: Locator, value: string): Promise<void> {
    await expect(locator).toBeVisible();
    await expect(locator).toBeEnabled();
    await locator.fill(value);
    await expect(locator).toHaveValue(value);
  }

  /**
   * Get text content of an element with proper waiting.
   */
  async getElementText(locator: Locator): Promise<string> {
    await expect(locator).toBeVisible();
    return (await locator.textContent()) ?? '';
  }

  /**
   * Check if an element is visible without throwing on absence.
   */
  async elementExists(locator: Locator): Promise<boolean> {
    try {
      await expect(locator).toBeVisible({ timeout: 1000 });
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Take a screenshot for debugging.
   * @template-utility — Available for page objects to use when needed.
   */
  // noinspection JSUnusedGlobalSymbols
  async takeScreenshot(name: string): Promise<void> {
    await this.page.screenshot({
      path: `.e2e/debug-screenshots/${name}-${Date.now()}.png`,
      fullPage: true,
    });
  }
}
