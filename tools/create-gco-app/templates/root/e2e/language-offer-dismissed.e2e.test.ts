import { expect, test } from '@playwright/test';

import { OFFER_DISMISSED_COOKIE } from './helpers/offer-dismissed.js';
import { serverRendered, shippedLanguages, websiteURL, WEBSITES } from './helpers/websites.js';

/**
 * The proof that this suite runs with the website's suggestion line dismissed (`helpers/offer-dismissed.ts`): on a
 * page of each website in a language other than the browser's, under the suite's own setup, the line stays hidden
 * and no offer file is fetched. Without the dismissal the module would fetch one there in static mode, and the server
 * would render one in SSR mode, since the browser's language (`en-US`) differs from the page's. A website that serves
 * English alone has no such page, so it registers no such test.
 */
for (const website of WEBSITES) {
  const tag = shippedLanguages(website).find((shipped) => shipped.split('-')[0] !== 'en');
  if (tag === undefined) continue;
  test(`${website.name}: the suggestion line stays dismissed on a page in another language @smoke`, async ({
    context,
    page,
  }) => {
    const browserLanguage = await page.evaluate(() => navigator.languages[0]);
    expect(browserLanguage?.split('-')[0], 'the browser language').not.toBe(tag.split('-')[0]);
    expect(await context.cookies(), 'the dismissal cookie').toContainEqual(
      expect.objectContaining(OFFER_DISMISSED_COOKIE),
    );

    const offerFetches: string[] = [];
    page.on('request', (request) => {
      if (request.url().includes('/_i18n/offer/')) offerFetches.push(request.url());
    });
    const response = await page.goto(websiteURL(website, `${tag}/`));
    expect(response?.status()).toBe(200);
    // The module ran: it writes aria-expanded and starts any offer fetch in one task, so once the attribute is there
    // and one more page task has passed, a fetch it started has been seen.
    await expect(page.locator('button[popovertarget="lang-picker"]')).toHaveAttribute(
      'aria-expanded',
      'false',
    );
    await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 0)));
    // Static mode ships the line hidden for the module; SSR mode renders none after a dismissal.
    const line = page.locator('[data-lang-offer]');
    await expect(line).toHaveCount(serverRendered(website) ? 0 : 1);
    await expect(line).toBeHidden();
    await expect(page.locator('[data-lang-suggestion]')).toHaveCount(0);
    expect(offerFetches).toEqual([]);
  });
}
