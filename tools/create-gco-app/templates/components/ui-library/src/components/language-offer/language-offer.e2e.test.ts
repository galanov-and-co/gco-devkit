import { expect, test } from '@playwright/test';

test.beforeEach(async ({ page }) => {
  await page.goto('/iframe.html?id=components-language-offer--open');
  await expect(page.getByRole('complementary')).toBeVisible();
});

test('closing it hides it and remembers that', async ({ context, page }) => {
  await page.getByRole('button', { name: 'Schließen' }).click();
  await expect(page.getByRole('complementary')).toBeHidden();
  expect(await context.cookies()).toMatchObject([{ name: 'lang-offer', value: '1' }]);
});

test('following its link remembers the language', async ({ context, page }) => {
  await page.getByRole('link', { name: 'Auf Deutsch lesen' }).click();
  await expect(page).toHaveURL(/#de$/);
  expect(await context.cookies()).toMatchObject([{ name: 'locale', value: 'de' }]);
});
