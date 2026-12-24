import { expect, test } from '@playwright/test';

/**
 * Every class and state of the package: the header bar with its links, the plain and primary buttons at rest, under
 * `aria-disabled` (keeping their paint) and natively disabled, hovered and focused, the notice and the hint.
 */
test.beforeEach(async ({ page }) => {
  await page.goto('/tests/vrt/page.html');
  await page.evaluate('document.fonts.ready');
});

test('the page', async ({ page }) => {
  await expect(page).toHaveScreenshot('page.png', { fullPage: true });
});

test('a hovered button turns Ink', async ({ page }) => {
  await page.getByTestId('plain').hover();
  await expect(page.getByTestId('buttons')).toHaveScreenshot('button-hover.png');
});

test('a focused button draws the Ink ring', async ({ page }) => {
  await page.getByTestId('primary').focus();
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Tab');
  await expect(page.getByTestId('buttons')).toHaveScreenshot('button-focus.png');
});
