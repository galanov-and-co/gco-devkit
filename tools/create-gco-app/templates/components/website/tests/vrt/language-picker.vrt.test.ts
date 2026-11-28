import { expect, test } from '@playwright/test';

import { COMPONENT_ROOT } from '../../src/i18n/component-root.ts';
import { USER_FACING_LOCALES } from '../../src/i18n/locales.ts';
import { OFFER_DISMISSED_COOKIE } from './offer-dismissed.ts';
import { settle } from './settle.ts';

/**
 * The header's language picker, open on the English home page, on every viewport the VRT config runs: a popover
 * under the trigger on desktop, a bottom sheet on mobile.
 */
test('language picker open renders consistently @vrt', async ({ page }) => {
  await page.goto(`${COMPONENT_ROOT}en/`);
  await settle(page);
  await page.locator('button[popovertarget="lang-picker"]').click();
  await expect(page.locator('[data-lang-picker]')).toBeVisible();
  await expect(page).toHaveScreenshot('language-picker-open.png', { animations: 'disabled' });
});

/**
 * The proof that every test here runs with the suggestion line dismissed (`offer-dismissed.ts`): on a page in a
 * language other than the browser's, the line stays hidden and no offer file is fetched. Without the dismissal the
 * module would fetch one there.
 */
test('the suggestion line stays dismissed on a page in another language @vrt', async ({
  context,
  page,
}) => {
  const tag = USER_FACING_LOCALES.find((shipped) => shipped.split('-')[0] !== 'en');
  if (tag === undefined) throw new Error('the website ships no language but English');
  expect(await context.cookies(), 'the dismissal cookie').toContainEqual(
    expect.objectContaining(OFFER_DISMISSED_COOKIE),
  );
  const offerFetches: string[] = [];
  page.on('request', (request) => {
    if (request.url().includes('/_i18n/offer/')) offerFetches.push(request.url());
  });
  // The watch covers what the page requests up to `load`. That is enough: `initOffer` awaits nothing
  // before its fetch, so the request starts at module init, before `load`.
  const response = await page.goto(`${COMPONENT_ROOT}${tag}/`);
  await settle(page);
  expect(response?.status()).toBe(200);
  expect(
    (await page.evaluate(() => navigator.languages[0]))?.split('-')[0],
    'the browser language',
  ).not.toBe(tag.split('-')[0]);
  // The module ran (it writes aria-expanded at init), and the line it would fill is on the page.
  await expect(page.locator('button[popovertarget="lang-picker"]')).toHaveAttribute(
    'aria-expanded',
    'false',
  );
  // Static mode ships the line hidden for the module; SSR mode renders none after a dismissal.
  await expect(page.locator('[data-lang-suggestion]')).toHaveCount(0);
  await expect(page.locator('[data-lang-offer]')).toBeHidden();
  expect(offerFetches).toEqual([]);
});
