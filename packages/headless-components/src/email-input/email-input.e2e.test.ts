import AxeBuilder from '@axe-core/playwright';
import type { Page } from '@playwright/test';

import { expect, test } from '../../tests/story-test.ts';

const email = (page: Page) => page.getByRole('textbox', { name: 'Email' });
const cursor = (page: Page) =>
  email(page).evaluate((input) => (input as HTMLInputElement).selectionStart);

test('shows small letters and no spaces, and keeps the cursor in its place', async ({
  page,
  openStory,
}) => {
  await openStory('email-input--empty');
  await email(page).pressSequentially('Dana@ Example.com');
  await expect(email(page)).toHaveValue('dana@example.com');
  await email(page).evaluate((input) => (input as HTMLInputElement).setSelectionRange(1, 1));
  await email(page).pressSequentially('X ');
  await expect(email(page)).toHaveValue('dxana@example.com');
  expect(await cursor(page)).toBe(2);
  expect((await new AxeBuilder({ page }).include('label').analyze()).violations).toEqual([]);
});

test('corrects what stood there before', async ({ page, openStory }) => {
  await openStory('email-input--filled');
  await expect(email(page)).toHaveValue('dana@example.com');
  await expect(email(page)).not.toBeFocused();
});

test("the field's other listeners read the corrected address", async ({ page, openStory }) => {
  await openStory('email-input--empty');
  const read = await email(page).evaluate((element) => {
    const input = element as HTMLInputElement;
    let value = '';
    input.addEventListener('input', () => (value = input.value));
    input.value = 'DANA';
    input.dispatchEvent(new InputEvent('input', { bubbles: true }));
    return value;
  });
  expect(read).toBe('dana');
});

test('waits until a letter is put together', async ({ page, openStory }) => {
  await openStory('email-input--empty');
  const values = await email(page).evaluate((element) => {
    const input = element as HTMLInputElement;
    const seen: string[] = [];
    input.addEventListener('input', () => seen.push(input.value));
    input.value = 'É';
    input.dispatchEvent(new InputEvent('input', { isComposing: true, bubbles: true }));
    input.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));
    return seen;
  });
  expect(values).toEqual(['É', 'é']);
});
