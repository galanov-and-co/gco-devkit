import { expect, test } from '@playwright/test';

test.beforeEach(async ({ page }) => {
  await page.goto('/iframe.html?id=components-language-picker--closed');
  // The story and its script are there.
  await expect(page.getByRole('button', { name: 'Language' })).toHaveAttribute(
    'aria-expanded',
    'false',
  );
});

test('finds a language and goes there, with the keyboard only', async ({ page }) => {
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Tab');
  await expect(page.getByRole('searchbox', { name: 'Search languages' })).toBeFocused();
  await page.keyboard.type('german');
  await expect(page.getByRole('listitem')).toHaveText(['Deutsch German']);
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/#de$/);
});

test('Escape closes it and returns to its button', async ({ page }) => {
  const button = page.getByRole('button', { name: 'Language' });
  await button.click();
  await expect(page.getByRole('dialog', { name: 'Language' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toBeHidden();
  await expect(button).toBeFocused();
});
