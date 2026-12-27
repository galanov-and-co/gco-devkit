import { expect, test } from '@playwright/test';

// The server's markup shows the offer before its script has run, and nothing on the page tells when it has. A click
// before that isn't heard, so these tests click until one is, as a visitor would.

test.beforeEach(async ({ page }) => {
  await page.goto('/iframe.html?id=components-language-offer--open');
  await expect(page.getByRole('complementary')).toBeVisible();
});

test('closing it hides it and remembers that', async ({ context, page }) => {
  await expect(async () => {
    await page.getByRole('button', { name: 'Schließen' }).click();
    expect(await page.getByRole('complementary').isVisible()).toBe(false);
  }).toPass();
  expect(await context.cookies()).toMatchObject([{ name: 'lang-offer', value: '1' }]);
});

test('following its link remembers the language', async ({ context, page }) => {
  await expect(async () => {
    await page.getByRole('link', { name: 'Auf Deutsch lesen' }).click();
    expect(await context.cookies()).toMatchObject([{ name: 'locale', value: 'de' }]);
  }).toPass();
  await expect(page).toHaveURL(/#de$/);
});
