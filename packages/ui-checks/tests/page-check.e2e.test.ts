import { expect, test, type Browser } from '@playwright/test';
import { join } from 'node:path';

import { findProblems } from '../src/find-problems.ts';
import { languagesByView, VIEWS, type ViewName } from '../src/views.ts';
import { GOOD, PLANTED, TALL } from './planted.ts';
import { startServer } from './serve.ts';
import { sampleHtml, type SamplePage } from './texts.ts';

interface Opened {
  view: ViewName;
  language: string;
}

async function check(
  browser: Browser,
  page: SamplePage,
  { view, language }: Opened,
): Promise<string[]> {
  const { width, height, target, touch, dark } = VIEWS[view];
  const context = await browser.newContext({
    viewport: { width, height },
    hasTouch: touch,
    colorScheme: dark ? 'dark' : 'light',
  });
  const tab = await context.newPage();
  await tab.route('**/*', (route) => {
    const { pathname } = new URL(route.request().url());
    // As `vite preview` answers every address it doesn't know.
    if (pathname === '/' || pathname.startsWith('/page.'))
      return route.fulfill({ contentType: 'text/html', body: sampleHtml(page, language) });
    if (pathname.startsWith('/unreachable')) return route.abort('connectionrefused');
    if (pathname === '/hanging.png') return;
    return pathname === '/data' ? route.fulfill({ json: {} }) : route.fulfill({ status: 404 });
  });
  const problems = await findProblems(
    tab,
    { url: 'http://sample.test/', story: false },
    { target },
  );
  await context.close();
  return problems;
}

/** Every way the check opens a page of a project with several languages. */
const EVERYWHERE = (
  Object.entries(languagesByView(['en', 'de', 'th', 'ja'])) as [ViewName, string[]][]
).flatMap(([view, languages]) => languages.map((language) => ({ view, language })));

for (const [name, { finds, ...page }] of Object.entries(PLANTED))
  test(`finds: ${name}`, async ({ browser }) => {
    const others: string[] = [];
    for (const opened of EVERYWHERE) {
      const problems = await check(browser, page, opened);
      if (problems.some((problem) => finds.test(problem))) return;
      others.push(...problems);
    }
    throw new Error(`Not found. The check found: ${others.join('\n') || 'nothing'}`);
  });

test('accepts a good page everywhere', async ({ browser }) => {
  for (const opened of EVERYWHERE) expect(await check(browser, {}, opened)).toEqual([]);
});

for (const [name, page] of Object.entries(GOOD))
  test(`accepts: ${name}`, async ({ browser }) => {
    expect(await check(browser, page, { view: 'small phone', language: 'en-XA' })).toEqual([]);
  });

test('finds: Burmese letters cut off where Latin letters fit', async ({ browser }) => {
  expect(await check(browser, TALL, { view: 'small phone', language: 'en' })).toEqual([]);
  expect(await check(browser, TALL, { view: 'small phone', language: 'my' })).toEqual([
    expect.stringMatching(/^text cut off: \d+px by <div\.x>/),
  ]);
});

test.describe('stories', () => {
  const checkStory = async (browser: Browser, story: string, globals = 'text:en;theme:light') => {
    await using server = await startServer(join(import.meta.dirname, '.stories'));
    const context = await browser.newContext({ viewport: VIEWS['small phone'] });
    const page = await context.newPage();
    const url = `${server.url}/iframe.html?id=samples--${story}&viewMode=story&globals=${globals}`;
    const problems = await findProblems(page, { url, story: true }, { target: 44 });
    expect(decodeURIComponent(page.url()), "the add-on's own scan is off").toContain(
      'a11y.manual:!true',
    );
    await context.close();
    return problems;
  };

  test('accepts a good story, without landmarks and with a slow animation', async ({ browser }) => {
    expect(await checkStory(browser, 'good')).toEqual([]);
    expect(await checkStory(browser, 'fading')).toEqual([]);
  });

  test('accepts a text link, with or without a sentence around it', async ({ browser }) => {
    expect(await checkStory(browser, 'text-link')).toEqual([]);
    expect(await checkStory(browser, 'link-in-sentence')).toEqual([]);
  });

  test('a story shows its text as chosen, also text that comes later, and the original again', async ({
    page,
  }) => {
    await using server = await startServer(join(import.meta.dirname, '.stories'));
    await page.goto(
      `${server.url}/iframe.html?id=samples--texts&viewMode=story&globals=text:ar-XB`,
    );
    const story = page.locator('#storybook-root > div');
    const html = page.locator('html');
    await expect(story).toHaveText('ar-XB[Hello] npm runAda');
    await expect(story.locator('img')).toHaveAttribute('alt', 'ar-XB[A cat]');
    await expect(html).toHaveAttribute('dir', 'rtl');

    const late = await story.evaluate(async (element) => {
      element.append(' Later');
      element.querySelector('img')!.alt = 'A dog';
      // The next frame is the first one that somebody could see.
      await new Promise(requestAnimationFrame);
      return [element.lastChild!.nodeValue, element.querySelector('img')!.alt];
    });
    expect(late).toEqual([' ar-XB[Later]', 'ar-XB[A dog]']);

    await page.evaluate(() => {
      const { channel } = (
        window as unknown as {
          __STORYBOOK_PREVIEW__: { channel: { emit: (name: string, change: object) => void } };
        }
      ).__STORYBOOK_PREVIEW__;
      channel.emit('updateGlobals', { globals: { text: 'en' } });
    });
    await expect(story).toHaveText('Hello npm runAda Later');
    await expect(story.locator('img')).toHaveAttribute('alt', 'A dog');
    await expect(html).toHaveAttribute('dir', 'ltr');
  });

  test('finds a setting the Storybook does not have, and one that does nothing', async ({
    browser,
  }) => {
    expect(await checkStory(browser, 'good', 'text:en;look:dark')).toEqual([
      expect.stringMatching(/^doesn't open: the Storybook has no toolbar setting look with dark/),
    ]);
    expect(await checkStory(browser, 'good', 'text:en;theme:drak')).toEqual([
      expect.stringMatching(
        /^doesn't open: the toolbar setting theme has no drak, only light, dark/,
      ),
    ]);
    expect(await checkStory(browser, 'good', 'text:ar-XB;theme:light')).toEqual([]);
    expect(await checkStory(browser, 'left-to-right', 'text:ar-XB;theme:light')).toEqual([
      expect.stringMatching(/^doesn't open: the setting text:ar-XB doesn't turn the story/),
    ]);
  });

  for (const [story, problem] of [
    ['empty', /^doesn't open: the story shows nothing/],
    ['crashed', /^doesn't open: the story crashed: no such option/],
    ['small-button', /^small target: 28x28 <button\.tiny>/],
    ['button-link', /^small target: \d+x\d+ <a\.tiny>/],
    ['inline-button-link', /^small target: \d+x\d+ <a\.tiny>/],
    ['icon-link', /^small target: \d+x\d+ <a\.tiny>/],
  ] as const)
    test(`finds: ${story} story`, async ({ browser }) => {
      expect(await checkStory(browser, story)).toEqual(
        expect.arrayContaining([expect.stringMatching(problem)]),
      );
    });
});
