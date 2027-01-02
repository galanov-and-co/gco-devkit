import AxeBuilder from '@axe-core/playwright';

import { expect, test } from '../../tests/story-test.ts';

test.beforeEach(async ({ page, openStory }) => {
  await openStory('suggestions--people');
  const field = page.getByRole('combobox', { name: 'Email' });
  await field.pressSequentially('ann');
  await expect(page.getByRole('option')).toHaveCount(3);
});

test('the keyboard chooses a suggestion, and the next Enter sends it', async ({ page }) => {
  const field = page.getByRole('combobox');
  await field.press('ArrowDown');
  await field.press('ArrowDown');
  await field.press('Enter');
  await expect(field).toHaveValue('anne@example.com');
  await expect(page.getByRole('listbox')).toBeHidden();
  await expect(page.locator('output')).toBeEmpty();
  await field.press('Enter');
  await expect(page.locator('output')).toHaveText('Added: anne@example.com');
});

test('the mouse chooses a suggestion, and the field keeps the focus', async ({ page }) => {
  await page.getByRole('option', { name: 'Anne Lund' }).click();
  await expect(page.getByRole('combobox')).toHaveValue('anne@example.com');
  await expect(page.getByRole('combobox')).toBeFocused();
  await expect(page.getByRole('listbox')).toBeHidden();
});

test('the arrow keys work after the list closed while a word was composed', async ({ page }) => {
  const field = page.getByRole('combobox');
  await field.dispatchEvent('compositionstart');
  await field.fill('an');
  await expect(page.getByRole('listbox')).toBeHidden();
  await field.dispatchEvent('compositionend');
  await field.fill('ann');
  await expect(page.getByRole('option')).toHaveCount(3);
  await field.press('ArrowDown');
  await expect(page.getByRole('option', { selected: true })).toHaveCount(1);
});

test('Enter without a choice sends what people typed', async ({ page }) => {
  await page.getByRole('combobox').press('Enter');
  await expect(page.locator('output')).toHaveText('Added: ann');
  await expect(page.getByRole('listbox')).toBeHidden();
});

test('has no accessibility mistakes, with a suggestion highlighted', async ({ page }) => {
  await page.getByRole('combobox').press('ArrowDown');
  await expect(page.getByRole('option', { selected: true })).toHaveCount(1);
  expect((await new AxeBuilder({ page }).include('[data-example]').analyze()).violations).toEqual(
    [],
  );
});
