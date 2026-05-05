import { faker } from '@faker-js/faker';
import { expect } from '@playwright/test';
import type { Page } from '@playwright/test';

/**
 * E2E Testing Helper Functions
 *
 * Common utilities and patterns for full-stack E2E tests.
 * Provides reusable functions for test setup, data generation, and assertions.
 */

/**
 * Test Data Generators
 */
export class E2ETestData {
  /**
   * Generate a unique test user for E2E scenarios.
   */
  static createTestUser(
    overrides: Partial<{
      firstName: string;
      lastName: string;
      email: string;
      password: string;
    }> = {},
  ) {
    return {
      firstName: faker.person.firstName(),
      lastName: faker.person.lastName(),
      email: faker.internet.email(),
      password: faker.internet.password({ length: 12 }),
      ...overrides,
    };
  }

  /**
   * Generate test form data.
   */
  static createFormData(fields: Record<string, 'text' | 'email' | 'number' | 'phone'>) {
    const data: Record<string, string> = {};

    Object.entries(fields).forEach(([fieldName, fieldType]) => {
      switch (fieldType) {
        case 'text':
          data[fieldName] = faker.lorem.words(2);
          break;
        case 'email':
          data[fieldName] = faker.internet.email();
          break;
        case 'number':
          data[fieldName] = faker.number.int({ min: 1, max: 1000 }).toString();
          break;
        case 'phone':
          data[fieldName] = faker.phone.number();
          break;
      }
    });

    return data;
  }
}

/**
 * Page Interaction Helpers
 */
export class E2EPageHelpers {
  /**
   * Wait for and handle form submission.
   */
  static async submitForm(page: Page, submitButtonSelector?: string) {
    const submitButton = submitButtonSelector
      ? page.locator(submitButtonSelector)
      : page.getByRole('button', { name: /submit|save|send/i }).first();

    await Promise.all([page.waitForLoadState('domcontentloaded'), submitButton.click()]);
  }

  /**
   * Handle cookie/privacy banners that might appear.
   */
  static async dismissCookieBanner(page: Page) {
    try {
      const cookieBannerSelectors = [
        '[data-testid*="cookie"]',
        '[id*="cookie"]',
        '[class*="cookie"]',
        'text=/accept.*cookies?/i',
        'text=/accept all/i',
      ];

      for (const selector of cookieBannerSelectors) {
        try {
          const banner = page.locator(selector);
          if (await banner.isVisible({ timeout: 2000 })) {
            await banner.click();
            await page.waitForTimeout(500);
            break;
          }
        } catch {
          // Continue trying other selectors
        }
      }
    } catch {
      // No cookie banner found, continue
    }
  }

  /**
   * Check for and handle error messages.
   */
  static async getErrorMessages(page: Page): Promise<string[]> {
    const errorSelectors = [
      '[role="alert"]',
      '[data-testid*="error"]',
      '.error',
      '.alert-error',
      '.text-error',
    ];

    const errors: string[] = [];

    for (const selector of errorSelectors) {
      try {
        const errorElements = page.locator(selector);
        const count = await errorElements.count();

        for (let i = 0; i < count; i++) {
          const errorText = await errorElements.nth(i).textContent();
          if (errorText?.trim()) {
            errors.push(errorText.trim());
          }
        }
      } catch {
        // Continue checking other selectors
      }
    }

    return errors;
  }
}

/**
 * Navigation Helpers
 */
export class E2ENavigationHelpers {
  /**
   * Navigate through a multi-step flow.
   */
  static async navigateSteps(
    page: Page,
    steps: {
      action: () => Promise<void>;
      waitFor?: string | (() => Promise<void>);
      description: string;
    }[],
  ) {
    for (let i = 0; i < steps.length; i++) {
      const step = steps[i]!;
      console.log(`Step ${i + 1}: ${step.description}`);

      await step.action();

      if (step.waitFor) {
        if (typeof step.waitFor === 'string') {
          await page.waitForURL(step.waitFor);
        } else {
          await step.waitFor();
        }
      }

      // Small pause between steps for stability
      await page.waitForTimeout(500);
    }
  }

  /**
   * Refresh page and wait for load.
   */
  static async refresh(page: Page) {
    await Promise.all([page.waitForLoadState('domcontentloaded'), page.reload()]);
  }
}

/**
 * Assertion Helpers
 */
export class E2EAssertions {
  /**
   * Assert that a success message appears.
   */
  // noinspection JSUnusedGlobalSymbols
  static async assertSuccessMessage(page: Page, expectedMessage?: string) {
    const successSelectors = [
      '[role="alert"]',
      '[data-testid*="success"]',
      '.success',
      '.alert-success',
      '.text-success',
    ];

    let found = false;
    for (const selector of successSelectors) {
      try {
        const element = page.locator(selector);
        if (await element.isVisible({ timeout: 5000 })) {
          found = true;
          if (expectedMessage) {
            await expect(element).toContainText(expectedMessage);
          }
          break;
        }
      } catch {
        // Continue trying other selectors
      }
    }

    if (!found) {
      throw new Error('No success message found on page');
    }
  }

  /**
   * Assert that no error messages are present.
   */
  static async assertNoErrors(page: Page) {
    const errors = await E2EPageHelpers.getErrorMessages(page);
    expect(errors).toHaveLength(0);
  }

  /**
   * Assert page accessibility basics.
   */
  static async assertBasicAccessibility(page: Page) {
    const title = await page.title();
    expect(title).toBeTruthy();
    expect(title).not.toBe('');

    const main = page.getByRole('main');
    await expect(main).toBeVisible();

    const buttons = page.getByRole('button');
    const buttonCount = await buttons.count();

    if (buttonCount > 0) {
      await buttons.first().focus();
      await expect(buttons.first()).toBeFocused();
    }
  }
}

/**
 * Browser Context Helpers
 */
export class E2EBrowserHelpers {
  /**
   * Clear all browser data between tests.
   */
  static async clearBrowserData(page: Page) {
    try {
      await page.evaluate(() => {
        try {
          localStorage.clear();
        } catch {
          // localStorage not available or access denied
        }
        try {
          sessionStorage.clear();
        } catch {
          // sessionStorage not available or access denied
        }
      });
    } catch {
      // Page evaluation failed, continue without clearing storage
    }

    try {
      await page.context().clearCookies();
    } catch {
      // Cookie clearing failed, continue
    }
  }
}
