import type { Page } from '@playwright/test';

/**
 * Waits until a page is ready to measure or shoot: the `load` event, then a forced layout so every
 * face the page uses starts loading, then `document.fonts.ready`. On a baseline match,
 * `toHaveScreenshot` passes on its first frame, so a paint after that frame goes unseen.
 *
 * Not `waitForLoadState('networkidle')`: locally, under host load, it sometimes never returned,
 * although every request had finished and Chromium had fired its own networkIdle, and the test ran
 * out of time (galanov-and-co/freerun#167).
 *
 * What `networkidle` waited for beyond these: requests started after `load`. These pages start
 * none. A face the page self-hosts (`src/i18n/self-hosted-fonts.ts`) starts loading at layout, and
 * `fonts.ready` covers it. In static mode `initOffer` fetches the suggestion line
 * (`_i18n/offer/<tag>.json`) at module init, before `load`, and fills it after `load`. Every VRT
 * test sets the dismissal cookie (`offer-dismissed.ts`), so it fetches nothing.
 */
export async function settle(page: Page): Promise<void> {
  await page.waitForLoadState('load');
  await page.evaluate(async () => {
    document.body.getBoundingClientRect();
    await document.fonts.ready;
  });
}
