import type { Page } from '@playwright/test';

/** Draws nothing and moves nothing, but every element is painted anew when it comes and when it goes. */
const REPAINT = '*, ::before, ::after { outline: 1px solid transparent !important }';

/**
 * Photographs the whole page. Chromium can draw a texture behind a box that ends between two pixels in two ways, by chance
 * on the first painting, so everything is painted once more before.
 */
export async function screenshot(page: Page): Promise<Buffer> {
  await page.evaluate(async (css) => {
    const nextFrame = () =>
      new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(css);
    document.adoptedStyleSheets.push(sheet);
    await nextFrame();
    document.adoptedStyleSheets = document.adoptedStyleSheets.filter((other) => other !== sheet);
    await nextFrame();
  }, REPAINT);
  return takePicture(page);
}

/** A picture of the whole page or the given part of it, as it happens to be painted. */
export const takePicture = (
  page: Page,
  clip?: { x: number; y: number; width: number; height: number },
): Promise<Buffer> =>
  page.screenshot({ fullPage: true, clip, animations: 'disabled', scale: 'css' });
