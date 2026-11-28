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
 * What these pages request after `load`: web fonts, which `fonts.ready` covers,
 * and in static mode the suggestion line, which `initOffer` fills from a fetch of
 * `_i18n/offer/<tag>.json`. Every VRT test sets the dismissal cookie (`offer-dismissed.ts`), so the
 * line renders nothing.
 */
export async function settle(page: Page): Promise<void> {
  await page.waitForLoadState('load');
  await page.evaluate(async () => {
    document.body.getBoundingClientRect();
    await document.fonts.ready;
  });
}
