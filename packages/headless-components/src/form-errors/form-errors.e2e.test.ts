import AxeBuilder from '@axe-core/playwright';
import type { Page } from '@playwright/test';

import { expect, test } from '../../tests/story-test.ts';

const field = (page: Page, name: string) => page.getByRole('textbox', { name });
const press = (page: Page, name: string) => page.getByRole('button', { name }).click();
const sent = (page: Page) => page.getByRole('status');

test('sending a form with mistakes shows them all and moves to the first', async ({
  page,
  openStory,
}) => {
  await openStory('form-errors--two-fields');
  await expect(field(page, 'Name')).not.toHaveAttribute('aria-invalid');
  await press(page, 'Save');
  await expect(field(page, 'Name')).toBeFocused();
  await expect(field(page, 'Name')).toHaveAttribute('aria-invalid', 'true');
  await expect(field(page, 'Name')).toHaveAccessibleDescription('Enter a name.');
  await expect(page.getByText('Enter a name.')).toBeVisible();
  await expect(field(page, 'Address')).toHaveAccessibleDescription(
    'Where people open your app. Start with https://',
  );
  await expect(sent(page)).toBeEmpty();
  expect((await new AxeBuilder({ page }).include('form').analyze()).violations).toEqual([]);
});

test('a message stays until its mistake is corrected, and the others stay too', async ({
  page,
  openStory,
}) => {
  await openStory('form-errors--two-fields');
  await press(page, 'Save');
  await field(page, 'Address').pressSequentially('http');
  await expect(page.getByText('Start with https://')).toBeVisible();
  await field(page, 'Address').pressSequentially('s://a');
  await expect(page.getByText('Start with https://')).toBeHidden();
  await expect(field(page, 'Address')).not.toHaveAttribute('aria-invalid');
  await expect(field(page, 'Address')).toHaveAccessibleDescription('Where people open your app.');
  await expect(page.getByText('Enter a name.')).toBeVisible();
  await field(page, 'Name').fill('Acme');
  await press(page, 'Save');
  await expect(sent(page)).toHaveText('Sent');
});

test('Enter in the field with the mistake tells a screen reader, though the focus stays', async ({
  page,
  openStory,
}) => {
  await openStory('form-errors--two-fields');
  await field(page, 'Name').press('Enter');
  await expect(field(page, 'Name')).toBeFocused();
  await expect(page.getByRole('alert')).toHaveText('Enter a name.');
});

test('radio buttons have one message, which goes with any answer', async ({ page, openStory }) => {
  await openStory('form-errors--radio-buttons');
  const group = page.getByRole('radiogroup', { name: 'Who can sign up?' });
  await press(page, 'Save');
  await expect(page.getByRole('radio', { name: 'Anyone' })).toBeFocused();
  await expect(group).toHaveAttribute('aria-invalid', 'true');
  await expect(group).toHaveAccessibleDescription('Choose one of the two.');
  await expect(page.getByText('Choose one of the two.')).toBeVisible();
  expect((await new AxeBuilder({ page }).include('form').analyze()).violations).toEqual([]);
  await page.getByRole('radio', { name: 'Invited people' }).check();
  await expect(page.getByText('Choose one of the two.')).toBeHidden();
  await expect(group).not.toHaveAttribute('aria-invalid');
  await expect(group).toHaveAccessibleDescription('');
  await press(page, 'Save');
  await expect(sent(page)).toHaveText('Sent');
});

test('a button that checks nothing sends the form', async ({ page, openStory }) => {
  await openStory('form-errors--two-fields');
  await press(page, 'Cancel');
  await expect(sent(page)).toHaveText('Sent');
  await expect(page.getByText('Enter a name.')).toBeHidden();
});

test('a reset takes the messages away', async ({ page, openStory }) => {
  await openStory('form-errors--two-fields');
  await press(page, 'Save');
  await press(page, 'Start again');
  await expect(page.getByText('Enter a name.')).toBeHidden();
  await expect(field(page, 'Name')).not.toHaveAttribute('aria-invalid');
});

test("the server's message goes away at the first change, and the field's own can follow", async ({
  page,
  openStory,
}) => {
  await openStory('form-errors--from-the-server');
  await expect(field(page, 'Name')).toHaveAccessibleDescription(/taken/);
  await field(page, 'Name').press('End');
  await field(page, 'Name').press('2');
  await expect(page.getByText('This name is taken.')).toBeHidden();
  await field(page, 'Name').fill('');
  await press(page, 'Save');
  await expect(field(page, 'Name')).toHaveAccessibleDescription('Enter a name.');
});

test("a field without a message is stopped with the browser's own", async ({ page, openStory }) => {
  await openStory('form-errors--field-without-message');
  await press(page, 'Save');
  await expect(field(page, 'Name')).toBeFocused();
  await expect(sent(page)).toBeEmpty();
});
