import type { Page } from '@playwright/test';

/** How long a page may stay busy or keep loading. A state that shows loading on purpose is taken after this. */
const PATIENCE_MS = 5000;

const STORY_MS = 15_000;

/** Where Storybook draws a story. */
export const STORY_ROOT = '#storybook-root';

const HIDE_DEV_TOOLS = '[data-dev-only] { display: none !important }';
/** Not `animation: none`: that would show the start of an animation instead of its end. */
const NO_MOVEMENT = `*, ::before, ::after { animation-delay: 0s !important; animation-duration: 0s !important;
  transition-delay: 0s !important; transition-duration: 0s !important }`;

export interface Opening {
  url: string;
  story: boolean;
  /** What the page answers, if not 200. */
  status?: number | undefined;
}

/** Opens a screen and waits until it is complete: its data is drawn, its fonts and images are there. Throws if it doesn't open. */
export async function openScreen(page: Page, { url, story, status = 200 }: Opening): Promise<void> {
  await page.addInitScript(
    (css) => {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(css);
      document.adoptedStyleSheets.push(sheet);
    },
    HIDE_DEV_TOOLS + (story ? NO_MOVEMENT : ''),
  );

  const response = await page.goto(url);
  const { pathname, search } = new URL(url);
  if (response?.status() !== status)
    throw new Error(`${pathname}${search} answers ${response?.status()}, not ${status}`);
  if (story) await waitForStory(page);
  // Neither wait is enough alone: a page can go quiet before it draws its data, and a script can mark the page late.
  await page.waitForLoadState('networkidle', { timeout: PATIENCE_MS }).catch(() => undefined);
  await page
    .waitForFunction(() => !document.querySelector('[aria-busy="true"]'), null, {
      timeout: PATIENCE_MS,
    })
    .catch(() => undefined);
  await page.evaluate(async () => {
    for (const image of document.images) image.loading = 'eager';
    await Promise.all([...document.images].map((image) => image.decode().catch(() => undefined)));
    await document.fonts.ready;
  });
}

/** A story that crashed or draws nothing leaves an empty page, which every later check would pass. */
async function waitForStory(page: Page): Promise<void> {
  await page.waitForFunction(
    () => {
      const preview = (window as { __STORYBOOK_PREVIEW__?: { currentRender?: { phase?: string } } })
        .__STORYBOOK_PREVIEW__;
      return (
        preview?.currentRender?.phase === 'finished' ||
        document.body.classList.contains('sb-show-errordisplay')
      );
    },
    null,
    { timeout: STORY_MS },
  );
  const failure = page.locator('body.sb-show-errordisplay #error-message');
  if (await failure.count())
    throw new Error(`the story crashed: ${(await failure.textContent())?.split('\n')[0]}`);
  const drawn = await page.locator(STORY_ROOT).evaluate((root) =>
    [...root.querySelectorAll('*')].some((element) => {
      const { width, height } = element.getBoundingClientRect();
      return width > 0 && height > 0;
    }),
  );
  if (!drawn) throw new Error('the story shows nothing');
}
