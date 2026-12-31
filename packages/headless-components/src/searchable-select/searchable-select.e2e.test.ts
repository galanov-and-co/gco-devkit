import AxeBuilder from '@axe-core/playwright';
import type { Page } from '@playwright/test';

import { expect, test } from '../../tests/story-test.ts';

const button = (page: Page) => page.locator('button[popovertarget=cities]');
const popup = (page: Page) => page.locator('#cities');
const search = (page: Page) => page.getByRole('combobox', { name: 'Search' });
const option = (page: Page, name: string) => page.getByRole('option', { name, exact: true });
const highlighted = (page: Page) => page.locator('[role=option][aria-selected=true]');

test.beforeEach(async ({ page, openStory }) => {
  await openStory('searchable-select--cities');
  await expect(button(page)).toHaveAttribute('aria-expanded', 'false');
});

test('opens at the chosen value, with the focus in the search', async ({ page }) => {
  for (const open of [
    () => button(page).click(),
    () => button(page).press('Enter'),
    () => button(page).press('ArrowDown'),
  ]) {
    await open();
    await expect(search(page)).toBeFocused();
    await expect(highlighted(page)).toHaveText('Seoul');
    await expect(highlighted(page)).toBeInViewport({ ratio: 1 });
    await expect(button(page)).toHaveAttribute('aria-expanded', 'true');
    await page.keyboard.press('Escape');
    await expect(popup(page)).toBeHidden();
    await expect(button(page)).toBeFocused();
    await expect(button(page)).toHaveAttribute('aria-expanded', 'false');
  }
});

test('has no accessibility mistakes, open, searched and without a match', async ({ page }) => {
  await button(page).click();
  for (const text of ['', 'pa', 'xyz']) {
    await search(page).fill(text);
    expect((await new AxeBuilder({ page }).include('[data-example]').analyze()).violations).toEqual(
      [],
    );
  }
});

test('typing finds without accents and in any order, and Enter takes the first match', async ({
  page,
}) => {
  await button(page).click();
  await search(page).fill('paulo sao');
  await expect(page.getByRole('option')).toHaveText(['São Paulo']);
  await search(page).fill('BO');
  await expect(highlighted(page)).toHaveText('Bogotá');
  await page.keyboard.press('Enter');
  await expect(popup(page)).toBeHidden();
  await expect(button(page)).toHaveText('Bogotá');
  await expect(button(page)).toBeFocused();
});

test('typing on the button starts the search', async ({ page }) => {
  await button(page).focus();
  await page.keyboard.type('zu');
  await expect(search(page)).toHaveValue('zu');
  await page.keyboard.press('Enter');
  await expect(button(page)).toHaveText('Zürich');
});

test('says when nothing matches, and starts afresh the next time', async ({ page }) => {
  await button(page).click();
  await search(page).fill('xyz');
  await expect(page.getByRole('status')).toHaveText('Nothing found');
  await page.keyboard.press('Enter');
  await expect(popup(page)).toBeVisible();
  await page.keyboard.press('Escape');
  await button(page).click();
  await expect(search(page)).toHaveValue('');
  await expect(page.getByRole('option')).toHaveCount(20);
  await expect(page.getByRole('status')).toHaveText('');
});

test('the mouse and the keyboard share one highlight', async ({ page }) => {
  await button(page).click();
  await expect(highlighted(page)).toHaveText('Seoul');
  await option(page, 'Sydney').hover();
  await expect(highlighted(page)).toHaveText(['Sydney']);
  await page.keyboard.press('ArrowDown');
  await expect(highlighted(page)).toHaveText(['Tokyo']);
  await option(page, 'Paris').click();
  await expect(button(page)).toHaveText('Paris');
  await expect(popup(page)).toBeHidden();
});

test('calls the page only for another value', async ({ page }) => {
  await button(page).click();
  // The page writes the value again with every call, and with it takes this away.
  await page.locator('#value').evaluate((value) => value.append('!'));
  await option(page, 'Seoul').click();
  await expect(popup(page)).toBeHidden();
  await expect(button(page)).toHaveText('Seoul!');
});

test('a finger opens the list without the keyboard of the phone', async ({ page }) => {
  await button(page).dispatchEvent('pointerdown', { pointerType: 'touch' });
  await button(page).evaluate((element: HTMLElement) => {
    element.click();
  });
  await expect(popup(page)).toBeFocused();
  await expect(highlighted(page)).toBeInViewport({ ratio: 1 });
});

test('Tab closes the list and goes on after the button', async ({ page }) => {
  await page
    .locator('[data-example]')
    .evaluate((story) => story.insertAdjacentHTML('afterend', '<input aria-label="Next">'));
  await button(page).click();
  await expect(search(page)).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(popup(page)).toBeHidden();
  await expect(page.getByLabel('Next')).toBeFocused();
});

test('disturbs neither a form nor a dialog around it', async ({ page }) => {
  await page.locator('[data-example]').evaluate((story) => {
    const [dialog, form] = [document.createElement('dialog'), document.createElement('form')];
    story.replaceWith(dialog);
    dialog.append(form);
    form.append(story);
    dialog.showModal();
    document.title = 'quiet';
    for (const type of ['input', 'change', 'submit']) {
      form.addEventListener(type, () => (document.title = type));
    }
  });
  await button(page).click();
  await search(page).fill('xyz');
  await page.keyboard.press('Enter');
  await search(page).fill('oslo');
  await page.keyboard.press('Enter');
  await expect(button(page)).toHaveText('Oslo');
  await button(page).click();
  await expect(search(page)).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(popup(page)).toBeHidden();
  await expect(page.locator('dialog')).toHaveJSProperty('open', true);
  await expect(page).toHaveTitle('quiet');
});

test('takes options that come only when it opens, and many', async ({ page, openStory }) => {
  await openStory('searchable-select--five-hundred');
  await expect(button(page)).toHaveAttribute('aria-expanded', 'false');
  await popup(page).evaluate((element) => {
    const list = element.querySelector('ul')!;
    const options = [...list.children];
    list.replaceChildren();
    element.addEventListener('beforetoggle', () => {
      queueMicrotask(() => {
        list.replaceChildren(...options);
      });
    });
  });
  await button(page).click();
  await expect(highlighted(page)).toHaveText('Role 480');
  await expect(highlighted(page)).toBeInViewport({ ratio: 1 });
  await search(page).fill('role 499');
  await expect(highlighted(page)).toHaveText('Role 499');
});
