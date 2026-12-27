import { test as base } from '@playwright/test';

export interface StoryOptions {
  direction: 'ltr' | 'rtl';
}

/**
 * `direction` comes from the project; `openStory` shows one story alone, in that direction, and without the accessibility
 * add-on's own scan: only one can run at a time.
 */
export const test = base.extend<StoryOptions & { openStory: (id: string) => Promise<void> }>({
  direction: ['ltr', { option: true }],
  openStory: async ({ page, direction }, use) => {
    await use(async (id) => {
      await page.goto(
        `/iframe.html?id=${id}&viewMode=story&globals=a11y.manual:!true;direction:${direction}`,
      );
      await page.locator('body.sb-show-main #storybook-root > *').first().waitFor();
    });
  },
});
export { expect } from '@playwright/test';
