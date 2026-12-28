import type { Page } from '@playwright/test';

/** How long a page may stay busy or keep loading. A state that shows loading on purpose is taken after this. */
const PATIENCE_MS = 5000;

const STORY_MS = 15_000;

/** A story that has left for another page took its elements with it, and Playwright would wait for them without end. */
const STILL_THERE = { timeout: PATIENCE_MS };

/** Where Storybook draws a story. */
export const STORY_ROOT = '#storybook-root';

const HIDE_DEV_TOOLS = '[data-dev-only] { display: none !important }';
/** Not `animation: none`: that would show the start of an animation instead of its end. */
const NO_MOVEMENT = `*, ::before, ::after { animation-delay: 0s !important; animation-duration: 0s !important;
  transition-delay: 0s !important; transition-duration: 0s !important }`;

export interface Opening {
  url: string;
  story: boolean;
  /** The Storybook has only one theme, so it may lack the setting for it. */
  oneTheme?: boolean | undefined;
  /** What the page answers, if not 200. */
  status?: number | undefined;
}

/** Opens a screen and waits until it is complete: its data is drawn, its fonts and images are there. Throws if it doesn't open. */
export async function openScreen(page: Page, opening: Opening): Promise<void> {
  await onListedScreen(page, opening, () => open(page, opening));
}

/**
 * Runs the steps on an open screen. Throws if the page has moved to another address by then: the steps saw that page, or
 * failed because of the move.
 */
export async function onListedScreen<Result>(
  page: Page,
  opening: Opening,
  steps: () => Promise<Result>,
): Promise<Result> {
  const [outcome] = await Promise.allSettled([steps()]);
  // While a page moves, Playwright still names the old address. A function runs only once the new page is there.
  await page.waitForFunction(() => true, null, { timeout: PATIENCE_MS }).catch(() => undefined);
  // A server that doesn't answer leaves the browser on a page of its own.
  const unanswered = outcome.status === 'rejected' && !page.url().startsWith('http');
  if (!unanswered && (await hasMoved(page, opening)))
    throw new Error(`${address(opening.url)} ends on ${address(page.url(), opening.url)}`);
  if (outcome.status === 'rejected') throw outcome.reason;
  return outcome.value;
}

/**
 * Whether the page shows another address than the listed one. The last slash doesn't count, because servers add or drop
 * it, nor do the query and the hash, which a page may rewrite. A story is known by its id: it may set any address.
 */
async function hasMoved(page: Page, { url, story }: Opening): Promise<boolean> {
  const shown = story ? await storyId(page) : undefined;
  if (shown) return shown !== new URL(url).searchParams.get('id');
  const place = (of: string) => {
    const { origin, pathname } = new URL(of);
    return origin + pathname.replace(/\/$/, '');
  };
  return place(page.url()) !== place(url);
}

/** The id of the story that Storybook shows, if the page is still a Storybook. */
async function storyId(page: Page): Promise<string | undefined> {
  return page
    .evaluate(() => (window as StorybookWindow).__STORYBOOK_PREVIEW__?.currentRender?.id)
    .catch(() => undefined);
}

/** An address as a message names it: without the server, unless it is another one than that of `listed`. */
function address(url: string, listed = url): string {
  const { origin, pathname, search } = new URL(url);
  return origin === new URL(listed).origin ? pathname + search : url;
}

async function open(
  page: Page,
  { url, story, oneTheme = false, status = 200 }: Opening,
): Promise<void> {
  await page.addInitScript(
    (css) => {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(css);
      document.adoptedStyleSheets.push(sheet);
    },
    HIDE_DEV_TOOLS + (story ? NO_MOVEMENT : ''),
  );

  // Storybook's accessibility add-on would scan the story too, and only one scan can run at a time.
  const response = await page.goto(story ? `${url};a11y.manual:!true` : url);
  if (response?.status() !== status)
    throw new Error(`${address(url)} answers ${response?.status()}, not ${status}`);
  if (story) await waitForStory(page, url, oneTheme);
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
async function waitForStory(page: Page, url: string, oneTheme: boolean): Promise<void> {
  await page.waitForFunction(
    () => {
      const preview = (window as StorybookWindow).__STORYBOOK_PREVIEW__;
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
    throw new Error(
      `the story crashed: ${(await failure.textContent(STILL_THERE))?.split('\n')[0]}`,
    );
  const drawn = await page.locator(STORY_ROOT).evaluate(
    (root) =>
      [...root.querySelectorAll('*')].some((element) => {
        const { width, height } = element.getBoundingClientRect();
        return width > 0 && height > 0;
      }),
    undefined,
    STILL_THERE,
  );
  if (!drawn) throw new Error('the story shows nothing');
  const settings = (new URL(url).searchParams.get('globals') ?? '').split(';').filter(Boolean);
  await checkSettings(
    page,
    settings.map((setting) => setting.split(':') as [string, string]),
    oneTheme,
  );
}

interface StorybookWindow {
  __STORYBOOK_PREVIEW__?: {
    currentRender?: { id?: string; phase?: string };
    storyStoreValue?: {
      userGlobals: { get: () => Record<string, unknown> };
      projectAnnotations: {
        globalTypes?: Record<string, { toolbar?: { items?: (string | { value?: string })[] } }>;
      };
    };
  };
}

/** Storybook ignores a setting it doesn't know, and every story would be checked in the same theme and text. */
async function checkSettings(
  page: Page,
  settings: [name: string, value: string][],
  oneTheme: boolean,
): Promise<void> {
  const { taken, offered } = await page.evaluate(() => {
    const store = (window as StorybookWindow).__STORYBOOK_PREVIEW__?.storyStoreValue;
    const types = Object.entries(store?.projectAnnotations.globalTypes ?? {});
    return {
      taken: store?.userGlobals.get() ?? {},
      offered: Object.fromEntries(
        types.map(([name, { toolbar }]) => [
          name,
          toolbar?.items?.map((item) => (typeof item === 'string' ? item : item.value)),
        ]),
      ),
    };
  });
  for (const [name, value] of settings) {
    if (name === 'theme' && oneTheme && !(name in taken)) continue;
    if (taken[name] !== value)
      throw new Error(
        `the Storybook has no toolbar setting ${name} with ${value}, only ${Object.keys(taken).join(', ')}`,
      );
    // Storybook takes any value for a setting it knows. An addon's setting may have no list.
    const values = offered[name];
    if (values && !values.includes(value))
      throw new Error(
        `the toolbar setting ${name} has no ${value}, only ${values.filter(Boolean).join(', ')}`,
      );
  }
  const mirrored = settings.some(([name, value]) => name === 'text' && value === 'ar-XB');
  if (
    mirrored &&
    (await page
      .locator(STORY_ROOT)
      .evaluate((root) => getComputedStyle(root).direction, undefined, STILL_THERE)) !== 'rtl'
  )
    throw new Error("the setting text:ar-XB doesn't turn the story right-to-left");
}
