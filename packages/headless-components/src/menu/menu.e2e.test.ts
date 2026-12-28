import AxeBuilder from '@axe-core/playwright';
import type { Locator, Page } from '@playwright/test';

import { expect, test } from '../../tests/story-test.ts';

const button = (page: Page) => page.getByRole('button', { name: 'Actions' });
const item = (page: Page, name: string) => page.getByRole('menuitem', { name, exact: true });
const popup = (page: Page, name: string) => page.getByRole('menu', { name, exact: true });

const boxOf = async (locator: Locator) => (await locator.boundingBox())!;
const centreOf = async (locator: Locator) => {
  const box = await boxOf(locator);
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
};
const expectInWindow = async (page: Page, locator: Locator) => {
  await expect(locator).toBeVisible();
  const box = await boxOf(locator);
  const { width, height } = page.viewportSize()!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(width);
  expect(box.y + box.height).toBeLessThanOrEqual(height);
};
/** After `page.clock.install()`: from here on time moves only with `page.clock.runFor`. */
const stopClock = async (page: Page) =>
  page.clock.pauseAt(await page.evaluate(() => Date.now() + 1000));

/** Chromium can undo a scroll in the first frames after a menu opens, sooner than anyone presses a key. */
const scrollToEnd = async (page: Page) => {
  await page.waitForTimeout(100);
  await page.keyboard.press('End');
};

test('arrow keys, Home and End move the focus, and wrap', async ({ page, openStory }) => {
  await openStory('menu--one-level');
  await button(page).focus();
  await page.keyboard.press('ArrowDown');
  await expect(item(page, 'Rename')).toBeFocused();
  await page.keyboard.press('ArrowUp');
  await expect(item(page, 'Delete')).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(item(page, 'Rename')).toBeFocused();
  await page.keyboard.press('End');
  await expect(item(page, 'Delete')).toBeFocused();
  await page.keyboard.press('Home');
  await expect(item(page, 'Rename')).toBeFocused();
});

test('typing finds an item, and a disabled one is skipped', async ({ page, openStory }) => {
  await page.clock.install();
  await openStory('menu--disabled-item');
  await button(page).click();
  await page.keyboard.press('ArrowDown');
  await expect(item(page, 'Delete')).toBeFocused();
  await page.keyboard.press('r');
  await expect(item(page, 'Rename')).toBeFocused();
  await page.clock.runFor(600);
  await page.keyboard.type('de');
  await expect(item(page, 'Delete')).toBeFocused();
});

test('a space belongs to the search, and the same letter again finds the next item', async ({
  page,
  openStory,
}) => {
  await page.clock.install();
  await openStory('menu--one-level');
  await button(page).click();
  await stopClock(page);
  await page.keyboard.type('dd');
  await expect(item(page, 'Delete')).toBeFocused();

  await page.clock.runFor(600);
  await item(page, 'Rename').evaluate((el) => (el.textContent = 'Share'));
  await item(page, 'Duplicate').evaluate((el) => (el.textContent = 'Share with team'));
  await page.keyboard.type('share w');
  await expect(item(page, 'Share with team')).toBeFocused();
});

test('typing finds an item in a script whose letters take two UTF-16 units', async ({
  page,
  openStory,
}) => {
  await page.clock.install();
  await openStory('menu--one-level');
  const items = page.getByRole('menuitem');
  await button(page).click(); // a closed menu's items have no role
  await expect(items.nth(0)).toBeFocused();
  // Adlam, which has capital letters too: the labels start with one, the keys send small ones.
  const labels = ['\u{1E900}\u{1E923}', '\u{1E902}\u{1E922}', '\u{1E902}\u{1E925}'];
  await items.evaluateAll((all, texts) => {
    all.forEach((el, i) => (el.textContent = texts[i]!));
  }, labels);
  // Playwright's keyboard sends no `keydown` for a letter that its layout lacks.
  const press = (key: string) =>
    page.evaluate((key) => {
      const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
      document.activeElement!.dispatchEvent(event);
    }, key);
  await expect(items).toHaveText(labels);
  await stopClock(page);
  await press('\u{1E924}');
  await expect(items.nth(1)).toBeFocused();
  await press('\u{1E924}');
  await expect(items.nth(2)).toBeFocused();

  await page.clock.runFor(600);
  await page.keyboard.press('Home');
  await press('\u{1E924}');
  await press('\u{1E925}');
  await expect(items.nth(2)).toBeFocused();
});

test('Space follows a link', async ({ page, openStory }) => {
  await openStory('menu--one-level');
  await page
    .locator('[role=menuitem]')
    .first()
    .evaluate((el) => {
      el.outerHTML = '<a role="menuitem" tabindex="-1" href="#there">Rename</a>';
    });
  await button(page).click();
  await expect(item(page, 'Rename')).toBeFocused();
  await page.keyboard.press('Space');
  await expect(page).toHaveURL(/#there$/);
  await expect(popup(page, 'Actions')).toBeHidden();
});

test('Enter opens the menu and picks an item, which closes everything', async ({
  page,
  openStory,
}) => {
  await openStory('menu--submenus');
  await button(page).focus();
  await page.keyboard.press('Enter');
  await expect(item(page, 'Rename')).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(item(page, 'Inbox')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('menu')).toHaveCount(0);
  await expect(button(page)).toBeFocused();
});

test('Escape, the button and a click outside close the menu', async ({ page, openStory }) => {
  await openStory('menu--one-level');
  await button(page).click();
  await expect(button(page)).toHaveAttribute('aria-expanded', 'true');
  // A click on the menu's edge, beside the items, must not take the keyboard away.
  await popup(page, 'Actions').click({ position: { x: 2, y: 2 } });
  await page.keyboard.press('Escape');
  await expect(popup(page, 'Actions')).toBeHidden();
  await expect(button(page)).toBeFocused();
  await expect(button(page)).toHaveAttribute('aria-expanded', 'false');

  await button(page).click();
  await expect(popup(page, 'Actions')).toBeVisible();
  await button(page).click();
  await expect(popup(page, 'Actions')).toBeHidden();
  await expect(button(page)).toBeFocused();

  await button(page).click();
  await expect(popup(page, 'Actions')).toBeVisible();
  await page.mouse.click(600, 600);
  await expect(popup(page, 'Actions')).toBeHidden();
});

test('Tab closes the menu and moves on from the button', async ({ page, openStory }) => {
  await openStory('menu--submenus');
  await page.evaluate(() => document.body.append(document.createElement('input')));
  await button(page).click();
  await item(page, 'Move to').press('Enter');
  await expect(item(page, 'Inbox')).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('menu')).toHaveCount(0);
  await expect(page.getByRole('textbox')).toBeFocused();
});

test('an action that moves the focus keeps it', async ({ page, openStory }) => {
  await openStory('menu--one-level');
  await page.evaluate(() => {
    const input = document.createElement('input');
    document.body.append(input);
    document.querySelector('[role=menuitem]')!.addEventListener('click', () => input.focus());
  });
  await button(page).click();
  await item(page, 'Rename').click();
  await expect(popup(page, 'Actions')).toBeHidden();
  await expect(page.getByRole('textbox')).toBeFocused();
});

test('a dialog that an item opens gives the focus back to the button', async ({
  page,
  openStory,
}) => {
  await openStory('menu--one-level');
  await page.evaluate(() => {
    const dialog = document.createElement('dialog');
    dialog.innerHTML = '<button>Close</button>';
    document.body.append(dialog);
    document.querySelector('[role=menuitem]')!.addEventListener('click', () => dialog.showModal());
  });
  const pick = [() => page.keyboard.press('Enter'), () => item(page, 'Rename').click()];
  for (const act of pick) {
    await button(page).click();
    await expect(item(page, 'Rename')).toBeFocused();
    await act();
    await expect(page.getByRole('dialog')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toBeHidden();
    await expect(button(page)).toBeFocused();
  }
});

test('calling it twice for one button changes nothing', async ({ page, openStory }) => {
  await openStory('menu--called-twice');
  await button(page).click();
  await expect(item(page, 'Rename')).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(item(page, 'Duplicate')).toBeFocused();
});

test('the arrow that points inward opens a submenu on that side, the other closes it', async ({
  page,
  openStory,
  direction,
}) => {
  await openStory('menu--submenus');
  const [inward, outward] =
    direction === 'rtl'
      ? (['ArrowLeft', 'ArrowRight'] as const)
      : (['ArrowRight', 'ArrowLeft'] as const);
  await button(page).click();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press(outward);
  await expect(popup(page, 'Move to')).toBeHidden();
  await expect(popup(page, 'Actions')).toBeVisible();
  await page.keyboard.press(inward);
  await expect(item(page, 'Inbox')).toBeFocused();

  const parent = await boxOf(item(page, 'Move to'));
  const child = await boxOf(item(page, 'Inbox'));
  if (direction === 'rtl') expect(child.x).toBeLessThan(parent.x);
  else expect(child.x).toBeGreaterThan(parent.x);

  await page.keyboard.press(outward);
  await expect(popup(page, 'Move to')).toBeHidden();
  await expect(item(page, 'Move to')).toBeFocused();
});

test('hover opens a submenu, and another item closes it', async ({ page, openStory }) => {
  await openStory('menu--submenus');
  await button(page).click();
  await item(page, 'Move to').hover();
  await expect(popup(page, 'Move to')).toBeVisible();
  await expect(item(page, 'Move to')).toBeFocused();
  await item(page, 'Rename').hover();
  await expect(popup(page, 'Move to')).toBeHidden();
  await expect(item(page, 'Rename')).toBeFocused();
});

test('a hover ends with a key, or when its item goes away', async ({ page, openStory }) => {
  const errors: Error[] = [];
  page.on('pageerror', (error) => errors.push(error));
  await page.clock.install();
  await openStory('menu--one-level');
  await button(page).click();
  await stopClock(page);
  await item(page, 'Delete').hover();
  await page.keyboard.press('Home');
  await page.clock.runFor(200);
  await expect(item(page, 'Rename')).toBeFocused();

  await item(page, 'Duplicate').hover();
  await item(page, 'Duplicate').evaluate((el) => el.remove());
  await page.clock.runFor(200);
  expect(errors).toEqual([]);
});

test('a resting mouse leaves the focus alone when the list scrolls under it', async ({
  page,
  openStory,
}) => {
  await openStory('menu--long-list');
  await button(page).click();
  await item(page, 'Version 3').hover();
  await expect(item(page, 'Version 3')).toBeFocused();
  await scrollToEnd(page);
  await expect(item(page, 'Version 40')).toBeFocused();
  await page.waitForTimeout(400);
  await expect(item(page, 'Version 40')).toBeFocused();
});

test('a submenu stays open while the pointer moves to it across another item', async ({
  page,
  openStory,
}) => {
  await page.clock.install();
  await openStory('menu--submenus');
  await button(page).click();
  await item(page, 'Move to').hover();
  await expect(popup(page, 'Move to')).toBeVisible();

  const start = await centreOf(item(page, 'Move to'));
  const end = await centreOf(item(page, 'Archive'));
  const neighbour = await boxOf(item(page, 'Delete'));
  // Slow on purpose: the pointer is over the other item for much longer than the hover delay. The clock stands still
  // between the steps, so a busy machine doesn't add to them.
  await stopClock(page);
  let crossed = 0;
  for (let step = 1; step <= 48; step++) {
    const x = start.x + ((end.x - start.x) * step) / 48;
    const y = start.y + ((end.y - start.y) * step) / 48;
    await page.mouse.move(x, y);
    await page.clock.runFor(40);
    if (y > neighbour.y && x > neighbour.x && x < neighbour.x + neighbour.width) crossed += 40;
  }
  expect(crossed).toBeGreaterThan(200);
  await page.clock.runFor(200);
  await expect(item(page, 'Archive')).toBeFocused();
});

/** Between the button and its menu, in pixels. */
const GAP = 4;

test('without room, menus change sides and keep their size', async ({
  page,
  openStory,
  direction,
}) => {
  await openStory('menu--submenus');
  await button(page).click();
  const trigger = await boxOf(button(page));
  const below = await boxOf(popup(page, 'Actions'));
  expect(below.y - GAP).toBeCloseTo(trigger.y + trigger.height, 0);
  await item(page, 'Move to').press('Enter');
  await expect(item(page, 'Inbox')).toBeFocused();
  const roomy = await boxOf(popup(page, 'Move to'));
  await page.keyboard.press('Escape');
  await expect(popup(page, 'Move to')).toBeHidden();
  await expect(item(page, 'Move to')).toBeFocused();
  await page.keyboard.press('Escape');

  const openAt = async (blockEnd: number, inlineEnd: number) => {
    await page.addStyleTag({
      content: `#storybook-root { position: fixed; inset-block-end: ${blockEnd}px; inset-inline-end: ${inlineEnd}px; padding: 0; }`,
    });
    await button(page).click();
    await item(page, 'Move to').press('Enter');
    await expectInWindow(page, popup(page, 'Actions'));
    await expectInWindow(page, popup(page, 'Move to'));
    return {
      trigger: await boxOf(button(page)),
      parent: await boxOf(item(page, 'Move to')),
      first: await boxOf(popup(page, 'Actions')),
      second: await boxOf(popup(page, 'Move to')),
    };
  };
  const inlineEndOf = (box: { x: number; width: number }) =>
    direction === 'rtl' ? box.x : box.x + box.width;

  // Almost enough room below the button, and beside the menu.
  const near = await openAt(136, 140);
  expect(near.first.y + near.first.height + GAP).toBeCloseTo(near.trigger.y, 0);
  expect(near.second.width).toBeCloseTo(roomy.width, 0);
  expect(near.second.height).toBeCloseTo(roomy.height, 0);
  if (direction === 'rtl') expect(near.second.x).toBeGreaterThan(near.parent.x);
  else expect(near.second.x).toBeLessThan(near.parent.x);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');

  // Hardly any: each menu lines up with what opened it at the other end.
  const corner = await openAt(0, 20);
  expect(inlineEndOf(corner.first)).toBeCloseTo(inlineEndOf(corner.trigger), 0);
  expect(corner.second.y + corner.second.height).toBeCloseTo(
    corner.parent.y + corner.parent.height,
    0,
  );
});

test('a menu taller than the window scrolls', async ({ page, openStory }) => {
  await openStory('menu--long-list');
  await button(page).click();
  await expectInWindow(page, popup(page, 'Actions'));
  await scrollToEnd(page);
  await expect(item(page, 'Version 40')).toBeInViewport({ ratio: 1 });
});

test('a submenu taller than the window scrolls beside its item, on the side with room', async ({
  page,
  openStory,
}) => {
  await page.setViewportSize({ width: 900, height: 160 });
  await openStory('menu--submenus');
  await page.addStyleTag({ content: '#storybook-root { position: fixed; inset-inline-end: 0; }' });
  await button(page).click();
  await item(page, 'Move to').press('Enter');
  await expectInWindow(page, popup(page, 'Move to'));
  const parent = await boxOf(item(page, 'Move to'));
  const child = await boxOf(popup(page, 'Move to'));
  expect(child.x + child.width <= parent.x || child.x >= parent.x + parent.width).toBe(true);
  await scrollToEnd(page);
  await expect(item(page, 'Archive')).toBeInViewport({ ratio: 1 });
});

test('the open menu passes the accessibility scan', async ({ page, openStory }) => {
  await openStory('menu--submenus');
  await button(page).click();
  await item(page, 'Move to').press('Enter');
  await expect(item(page, 'Inbox')).toBeFocused();
  const { violations } = await new AxeBuilder({ page }).include('#storybook-root').analyze();
  expect(violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.html).join(' ')}`)).toEqual([]);
});

test.describe('on a phone', () => {
  test.use({ hasTouch: true, viewport: { width: 375, height: 700 } });

  test('one tap opens each level inside the window, and one picks an item', async ({
    page,
    openStory,
  }) => {
    await openStory('menu--submenus');
    // Wide enough that a submenu fits on neither side.
    await page.addStyleTag({ content: '[role=menuitem] { min-inline-size: 13rem; }' });
    await button(page).tap();
    await expectInWindow(page, popup(page, 'Actions'));
    await item(page, 'Move to').tap();
    await expectInWindow(page, popup(page, 'Move to'));
    // A screen reader's click looks like a tap, and its user needs the focus in the submenu.
    await expect(item(page, 'Inbox')).toBeFocused();
    await item(page, 'Projects').tap();
    await expectInWindow(page, popup(page, 'Projects'));
    await item(page, 'Website').tap();
    await expect(page.getByRole('menu')).toHaveCount(0);
  });
});
