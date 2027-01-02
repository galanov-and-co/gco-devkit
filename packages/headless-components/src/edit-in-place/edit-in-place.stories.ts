import type { Meta, StoryObj } from '@storybook/html-vite';

import { attachEditInPlace, type EditInPlaceOptions } from './edit-in-place.ts';

interface Options extends EditInPlaceOptions {
  html: string;
}

/**
 * One small value that people change where it stands, such as a name or a note: Enter or a click elsewhere saves, Escape goes
 * back. For values that belong together, or a change with consequences, use a form with a button.
 *
 * It is ours because the browser has no such control, and keeping the focus and what people typed is easy to get wrong.
 *
 * **HTML it expects**, before `attachEditInPlace(element, { save })` runs, all in one element:
 *
 * - a `button` with the value in `[data-value]`; `data-empty` there is what an empty value says, such as "Add a note"
 * - the field, `hidden`: an `input` or a `textarea` with the same value and an `aria-label`. The browser's own rules check it,
 *   and `data-error` says what to do
 * - `role="alert"`, `hidden` and empty, for that message
 */
const meta = {
  title: 'Edit in place',
  render: ({ html, save }) => {
    const story = document.createElement('p');
    story.innerHTML = `<span id="edit">${html}</span> <button type="button">Elsewhere</button>`;
    attachEditInPlace(story.querySelector('#edit')!, { save });
    return story;
  },
  args: { save: () => undefined },
} satisfies Meta<Options>;
export default meta;

type Story = StoryObj<Options>;

const name = `
<button type="button">Name: <span data-value>Acme</span></button>
<input hidden value="Acme" aria-label="Name" required data-error="Enter a name." />
<span hidden role="alert"></span>`;

const later = <T>(result: T) => new Promise<T>((resolve) => setTimeout(resolve, 300, result));

export const Name: Story = { args: { html: name } };

export const EmptyNote: Story = {
  args: {
    html: `
<button type="button"><span data-value data-empty="Add a note" data-is-empty>Add a note</span></button>
<textarea hidden rows="1" aria-label="Note"></textarea>
<span hidden role="alert"></span>`,
  },
};

export const SavedByTheServer: Story = {
  args: { html: name, save: () => later(undefined) },
};

export const RefusedByTheServer: Story = {
  args: {
    html: name,
    save: (value) => later(value === 'Globex' ? 'This name is taken. Try another one.' : undefined),
  },
};

/** As with an email address that people confirm with a code. */
export const CountsLater: Story = {
  args: { html: name },
  render: ({ html }) => {
    const story = document.createElement('p');
    story.innerHTML = `<span id="edit">${html}</span>
<span hidden><button type="button">Confirm</button> <button type="button">Keep the old one</button></span>`;
    const [value, step] = story.querySelectorAll<HTMLElement>(':scope > span');
    const [yes, no] = step!.querySelectorAll('button');
    let wanted = '';
    const edit = attachEditInPlace(value!, {
      save: (typed) => {
        wanted = typed;
        step!.hidden = false;
        yes!.focus();
        return false;
      },
    });
    const end = (counts?: string) => {
      edit.finish(counts);
      step!.hidden = true;
    };
    yes!.addEventListener('click', () => end(wanted));
    no!.addEventListener('click', () => end());
    return story;
  },
};
