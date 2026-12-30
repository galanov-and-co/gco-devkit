import type { Meta, StoryObj } from '@storybook/html-vite';

import { attachEmailInput } from './email-input.ts';

interface Options {
  value: string;
}

/**
 * A field for an email address that shows it the way it is saved while people type or paste: small letters, no spaces.
 *
 * **HTML it expects**, before `attachEmailInput(input)` runs: `type="text"` with `inputmode="email"`, which brings the same
 * keyboard on a phone as `type="email"`, where a script can't keep the cursor in its place.
 */
const meta = {
  title: 'Email input',
  render: ({ value }) => {
    const story = document.createElement('label');
    story.innerHTML = `Email <input type="text" inputmode="email" autocomplete="email" autocapitalize="none" spellcheck="false" pattern="[^@\\s]+@[^@\\s]+\\.[^@\\s]+" />`;
    const input = story.querySelector('input')!;
    input.value = value;
    attachEmailInput(input);
    return story;
  },
  args: { value: '' },
} satisfies Meta<Options>;
export default meta;

type Story = StoryObj<Options>;

export const Empty: Story = {};

/** What people typed before the script came is corrected too. */
export const Filled: Story = { args: { value: ' Dana@Example.com' } };
