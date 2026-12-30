import type { Meta, StoryObj } from '@storybook/html-vite';

import { attachMessageAtControl } from './message-at-control.ts';
import './message-at-control.css';
import './message-at-control.stories.css';

interface Options {
  /** What the message says. */
  text: string;
}

/**
 * What came of an action, over the page and at the control that started it, when the word on the control doesn't say enough.
 * It goes with the next click anywhere and with Escape: no close button, no timer. Nothing on the page moves.
 *
 * It is ours because the browser's popover does most of it: only the click on it, and the place when the control is out of
 * sight, are missing.
 *
 * **HTML it expects**, before `attachMessageAtControl(message)` runs: `popover role="alert" data-message-at-control`. The page
 * opens it with `message.showPopover({ source: button })`.
 */
const meta = {
  title: 'Message at a control',
  render: ({ text }) => {
    const story = document.createElement('div');
    story.innerHTML = `
<button type="button">Save</button>
<div popover role="alert" data-message-at-control>${text} <button type="button">Try again</button></div>`;
    const message = story.querySelector<HTMLElement>('[popover]')!;
    const button = story.querySelector('button')!;
    attachMessageAtControl(message);
    button.addEventListener('click', () => message.showPopover({ source: button }));
    return story;
  },
} satisfies Meta<Options>;
export default meta;

type Story = StoryObj<Options>;

export const Short: Story = { args: { text: 'Not saved.' } };

export const Long: Story = {
  args: {
    text: 'Not saved, because the server didn’t answer. What you typed is still here. '.repeat(4),
  },
};
