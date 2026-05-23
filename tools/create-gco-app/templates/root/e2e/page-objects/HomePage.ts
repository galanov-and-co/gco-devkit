import type { Page } from '@playwright/test';

import { BasePage } from './BasePage.js';

/**
 * Page Object Model for the project's home page.
 *
 * Minimal scaffold — extend with selectors and assertions for project-specific
 * landing-page behaviour. Used by `e2e/smoke.e2e.test.ts` and any user-authored
 * full-stack tests.
 */
export class HomePage extends BasePage {
  constructor(page: Page) {
    super(page);
  }

  /**
   * Navigate to the home page (root path) and wait for it to be ready.
   */
  async goto(): Promise<void> {
    await super.goto('/');
  }
}
