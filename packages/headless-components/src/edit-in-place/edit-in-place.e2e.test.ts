import AxeBuilder from '@axe-core/playwright';
import type { Page } from '@playwright/test';

import { expect, test } from '../../tests/story-test.ts';

const root = (page: Page) => page.locator('#edit');
const shown = (page: Page) => root(page).getByRole('button');
const field = (page: Page) => page.getByRole('textbox');
const message = (page: Page) => page.getByRole('alert');

test('Enter saves, shows the new value and gives the focus back', async ({ page, openStory }) => {
  await openStory('edit-in-place--name');
  await shown(page).click();
  await expect(field(page)).toBeFocused();
  expect((await new AxeBuilder({ page }).include('#edit').analyze()).violations).toEqual([]);
  // All of it is selected, so typing replaces it.
  await page.keyboard.type('  Acme   Notes ');
  await page.keyboard.press('Enter');
  await expect(shown(page)).toHaveAccessibleName('Name: Acme Notes');
  await expect(shown(page)).toBeFocused();
  await expect(field(page)).toBeHidden();
  await expect(root(page)).toHaveAttribute('data-saved');
  await expect(root(page)).not.toHaveAttribute('data-saved', { timeout: 3000 });
});

test('Tab saves too, and the focus moves on', async ({ page, openStory }) => {
  await openStory('edit-in-place--name');
  await shown(page).click();
  await field(page).fill('Globex');
  await page.keyboard.press('Tab');
  await expect(shown(page)).toHaveAccessibleName('Name: Globex');
  await expect(shown(page)).not.toBeFocused();
});

test('a click elsewhere saves, and does its own work although its button moves', async ({
  page,
  openStory,
}) => {
  await openStory('edit-in-place--name');
  const elsewhere = page.getByRole('button', { name: 'Elsewhere' });
  await elsewhere.evaluate((button) => {
    button.addEventListener('click', () => (document.title = 'clicked'));
  });
  await shown(page).click();
  await field(page).fill('G');
  const { x, y, width, height } = (await elsewhere.boundingBox())!;
  await page.mouse.move(x + width - 2, y + height / 2);
  await page.mouse.down();
  // Longer than a click takes: the field stays until the button is up again.
  await page.waitForTimeout(100);
  await expect(field(page)).toBeVisible();
  await page.mouse.up();
  await expect(page).toHaveTitle('clicked');
  await expect(shown(page)).toHaveAccessibleName('Name: G');
});

test('saves only what is new', async ({ page, openStory }) => {
  await openStory('edit-in-place--name');
  await page.locator('input').evaluate((input: HTMLInputElement) => {
    input.defaultValue = 'Acme  Inc';
  });
  await shown(page).click();
  await expect(field(page)).toHaveValue('Acme  Inc');
  await page.keyboard.press('Enter');
  await expect(shown(page)).toBeFocused();
  await expect(root(page)).not.toHaveAttribute('data-saved');
});

test('holding Enter opens the field once', async ({ page, openStory }) => {
  await openStory('edit-in-place--name');
  await shown(page).focus();
  for (let press = 0; press < 4; press++) await page.keyboard.down('Enter');
  await expect(field(page)).toBeFocused();
  await page.keyboard.up('Enter');
  await field(page).fill('Globex');
  for (let press = 0; press < 4; press++) await page.keyboard.down('Enter');
  await expect(shown(page)).toHaveAccessibleName('Name: Globex');
});

test('Enter that finishes a word of an input method saves nothing', async ({ page, openStory }) => {
  await openStory('edit-in-place--name');
  await shown(page).click();
  await field(page).evaluate((input) => {
    for (const how of [{ isComposing: true }, { keyCode: 229 }]) {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, ...how }));
    }
  });
  await expect(field(page)).toBeFocused();
});

test('taken off the page, it saves nothing', async ({ page, openStory }) => {
  await openStory('edit-in-place--name');
  await shown(page).click();
  await field(page).fill('Glo');
  const value = await root(page).evaluate(async (element) => {
    element.remove();
    await new Promise((resolve) => setTimeout(resolve, 100));
    return element.querySelector('[data-value]')?.textContent;
  });
  expect(value).toBe('Acme');
});

test('Escape goes back, and closes nothing around it', async ({ page, openStory }) => {
  await openStory('edit-in-place--name');
  await root(page).evaluate((element) => {
    const dialog = document.createElement('dialog');
    element.before(dialog);
    dialog.append(element);
    dialog.showModal();
  });
  await shown(page).click();
  await field(page).fill('Globex');
  await page.keyboard.press('Escape');
  await expect(shown(page)).toHaveAccessibleName('Name: Acme');
  await expect(shown(page)).toBeFocused();
  await expect(page.getByRole('dialog')).toBeVisible();
  // Also in the hidden field, which a form around it sends.
  await expect(page.locator('input')).toHaveValue('Acme');
  await shown(page).click();
  await expect(field(page)).toHaveValue('Acme');
});

test('a mistake keeps the field open until it is corrected', async ({ page, openStory }) => {
  await openStory('edit-in-place--name');
  await shown(page).click();
  await field(page).fill(' ');
  await page.keyboard.press('Enter');
  await expect(message(page)).toHaveText('Enter a name.');
  await expect(field(page)).toBeFocused();
  await expect(field(page)).toHaveAttribute('aria-invalid', 'true');
  await expect(field(page)).toHaveAccessibleDescription('Enter a name.');
  await page.keyboard.type('G');
  await expect(message(page)).toBeHidden();
  await expect(field(page)).not.toHaveAttribute('aria-invalid');
  await expect(field(page)).toHaveAccessibleDescription('');
  await field(page).evaluate((input: HTMLInputElement) => (input.minLength = 3));
  await page.keyboard.type('l');
  await page.keyboard.press('Enter');
  await expect(message(page)).toHaveText('Enter a name.');
});

test('going to another window saves nothing', async ({ page, openStory }) => {
  await openStory('edit-in-place--name');
  await shown(page).click();
  await field(page).fill('Glo');
  // What the browser sends then: the field stays the active element.
  await field(page).evaluate((input) => {
    input.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
  });
  await expect(field(page)).toBeVisible();
  await expect(field(page)).toHaveValue('Glo');
});

test('an empty value says what people can do', async ({ page, openStory }) => {
  await openStory('edit-in-place--empty-note');
  await shown(page).click();
  await expect(field(page)).toHaveValue('');
  await field(page).fill('Only for the\nteam');
  await page.keyboard.press('Enter');
  await expect(shown(page)).toHaveAccessibleName('Only for the team');
  await shown(page).click();
  await field(page).fill('');
  await page.keyboard.press('Enter');
  await expect(shown(page)).toHaveAccessibleName('Add a note');
  await expect(shown(page).locator('[data-value]')).toHaveAttribute('data-is-empty');
});

test('the field stays, and takes nothing more, until the server has answered', async ({
  page,
  openStory,
}) => {
  await openStory('edit-in-place--saved-by-the-server');
  // The server answers when the test says so.
  await page.clock.install({ time: 0 });
  await page.clock.pauseAt(1000);
  await shown(page).click();
  await field(page).fill('Globex');
  await page.keyboard.press('Enter');
  await expect(root(page)).toHaveAttribute('aria-busy', 'true');
  await expect(field(page)).toHaveJSProperty('readOnly', true);
  await page.keyboard.press('Escape');
  await expect(field(page)).toBeVisible();
  await page.clock.runFor(300);
  await expect(shown(page)).toHaveAccessibleName('Name: Globex');
  await expect(shown(page)).toBeFocused();
  await expect(root(page)).not.toHaveAttribute('aria-busy');
});

test("the server's refusal keeps what people typed", async ({ page, openStory }) => {
  await openStory('edit-in-place--refused-by-the-server');
  await shown(page).click();
  await field(page).fill('Globex');
  await page.keyboard.press('Enter');
  await expect(message(page)).toHaveText('This name is taken. Try another one.');
  await expect(field(page)).toHaveValue('Globex');
  await expect(field(page)).toBeFocused();
  await field(page).fill('Globex Two');
  await page.keyboard.press('Enter');
  await expect(shown(page)).toHaveAccessibleName('Name: Globex Two');
});

test('a value that counts later leaves the old one', async ({ page, openStory }) => {
  await openStory('edit-in-place--counts-later');
  await shown(page).click();
  await field(page).fill('Globex');
  await page.keyboard.press('Enter');
  await expect(shown(page)).toHaveAccessibleName('Name: Acme');
  await expect(root(page)).not.toHaveAttribute('data-saved');
});

for (const { answer, name, isSaved } of [
  { answer: 'Confirm', name: 'Name: Globex', isSaved: true },
  { answer: 'Keep the old one', name: 'Name: Acme', isSaved: false },
]) {
  test(`after a further step, "${answer}" ends like any other change`, async ({
    page,
    openStory,
  }) => {
    await openStory('edit-in-place--counts-later');
    await shown(page).click();
    await field(page).fill('Globex');
    await page.keyboard.press('Enter');
    await page.getByRole('button', { name: answer }).press('Enter');
    await expect(shown(page)).toHaveAccessibleName(name);
    await expect(shown(page)).toBeFocused();
    await expect(root(page)).toHaveAttribute('data-rest', 'still');
    const edit = expect(root(page));
    await (isSaved ? edit : edit.not).toHaveAttribute('data-saved');
    await page.keyboard.press('Shift');
    await expect(root(page)).not.toHaveAttribute('data-rest');
  });
}

test('is plain text again right after, until the next key', async ({ page, openStory }) => {
  await openStory('edit-in-place--name');
  await shown(page).click();
  await page.keyboard.press('Enter');
  await expect(root(page)).toHaveAttribute('data-rest', 'still');
  await page.mouse.move(300, 300);
  await expect(root(page)).toHaveAttribute('data-rest', 'moved');
  await page.keyboard.press('Shift');
  await expect(root(page)).not.toHaveAttribute('data-rest');
});
