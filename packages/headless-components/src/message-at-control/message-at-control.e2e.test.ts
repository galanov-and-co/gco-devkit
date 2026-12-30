import AxeBuilder from '@axe-core/playwright';
import type { Locator, Page } from '@playwright/test';

import { expect, test } from '../../tests/story-test.ts';

const control = (page: Page) => page.getByRole('button', { name: 'Save' });
const message = (page: Page) => page.getByRole('alert');

async function boxOf(locator: Locator) {
  const box = await locator.boundingBox();
  if (box === null) throw new Error('nothing to measure');
  return box;
}

test('closes on a click on it, on a click elsewhere and on Escape', async ({ page, openStory }) => {
  await openStory('message-at-a-control--short');
  for (const close of [
    () => message(page).click({ position: { x: 5, y: 5 } }),
    () => page.mouse.click(5, 600),
    () => page.keyboard.press('Escape'),
  ]) {
    await control(page).click();
    await expect(message(page)).toBeVisible();
    await close();
    await expect(message(page)).toBeHidden();
  }
});

test('a press on its button closes it and does its work, which may open it again', async ({
  page,
  openStory,
}) => {
  await openStory('message-at-a-control--short');
  await page.locator('[popover] button').evaluate((button) => {
    button.addEventListener('click', () => {
      document.title += ' again';
      if (document.title.endsWith('again again')) {
        button.closest<HTMLElement>('[popover]')?.showPopover();
      }
    });
  });
  await control(page).click();
  expect((await new AxeBuilder({ page }).include('[popover]').analyze()).violations).toEqual([]);
  await message(page).getByRole('button').click();
  await expect(page).toHaveTitle(/ again$/);
  await expect(message(page)).toBeHidden();
  await control(page).click();
  await message(page).getByRole('button').click();
  await expect(page).toHaveTitle(/ again again$/);
  await expect(message(page)).toBeVisible();
});

test('goes and comes again when its control is pressed again from the keyboard', async ({
  page,
  openStory,
}) => {
  await openStory('message-at-a-control--short');
  await control(page).press('Enter');
  await expect(message(page)).toBeVisible();
  await message(page).evaluate((box: HTMLElement) => {
    document.title = '';
    box.addEventListener('beforetoggle', ({ newState }) => (document.title += ` ${newState}`));
  });
  await control(page).press('Enter');
  await expect(page).toHaveTitle('closed open');
  await expect(message(page)).toBeVisible();
  await expect(control(page)).toBeFocused();
});

test('opens under its control and moves nothing', async ({ page, openStory }) => {
  await openStory('message-at-a-control--short');
  const before = await boxOf(control(page));
  await control(page).click();
  const [button, box] = [await boxOf(control(page)), await boxOf(message(page))];
  expect(button).toEqual(before);
  expect(box.y).toBeCloseTo(button.y + button.height + 4, 0);
  expect(box.x).toBeGreaterThanOrEqual(16);
});

test('stands at the bottom of the window when its control is out of sight', async ({
  page,
  openStory,
}) => {
  await openStory('message-at-a-control--short');
  await control(page).evaluate((button: HTMLElement) => {
    document.body.style.minHeight = '300vh';
    window.scrollTo(0, 900);
    button.click();
  });
  await expect(message(page)).toBeInViewport({ ratio: 1 });
  const { height } = page.viewportSize() ?? { height: 0 };
  await expect
    .poll(async () => {
      const box = await boxOf(message(page));
      return box.y + box.height;
    })
    .toBeCloseTo(height - 16, 0);

  await control(page).evaluate((button: HTMLElement) => {
    window.scrollTo(0, 0);
    button.click();
  });
  const button = await boxOf(control(page));
  await expect
    .poll(async () => (await boxOf(message(page))).y)
    .toBeCloseTo(button.y + button.height + 4, 0);
});

test('stands in the window when its control is out of sight at the side', async ({
  page,
  openStory,
}) => {
  await openStory('message-at-a-control--short');
  await control(page).evaluate((button: HTMLElement) => {
    button.style.position = 'relative';
    button.style.insetInlineStart = '2000px';
    window.scrollTo(0, 0);
    button.click();
  });
  await expect.poll(async () => (await boxOf(message(page))).x).toBeGreaterThanOrEqual(0);
  await expect(message(page)).toBeInViewport({ ratio: 1 });
});

test('a message taller than the window starts in it and scrolls', async ({ page, openStory }) => {
  await page.setViewportSize({ width: 320, height: 160 });
  await openStory('message-at-a-control--long');
  await control(page).click();
  await expect.poll(async () => (await boxOf(message(page))).y).toBeGreaterThanOrEqual(0);
  const box = await boxOf(message(page));
  expect(box.x).toBeGreaterThanOrEqual(16);
  expect(box.x + box.width).toBeLessThanOrEqual(304);
  expect(box.height).toBeLessThanOrEqual(160);
});
