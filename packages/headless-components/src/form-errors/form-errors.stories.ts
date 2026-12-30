import type { Meta, StoryObj } from '@storybook/html-vite';

import { attachFormErrors } from './form-errors.ts';

interface Options {
  form: string;
}

/**
 * Shows each field's own message when people send a form with mistakes, in place of the browser's bubble, and moves the
 * focus to the first one. A message goes away once the browser finds nothing wrong with the field any more.
 *
 * It is ours because the browser already checks the fields: only its messages are missing.
 *
 * **HTML it expects**, before `attachFormErrors(form)` runs, for each field:
 *
 * - the browser's own rules, such as `required`, `pattern` or `type="url"`
 * - `aria-errormessage` with the id of the element for the message, which is `hidden`
 * - `data-error` with the message: what to do, such as "Enter a name."
 *
 * Radio buttons have one message for all of them: put both on a group around them, `<fieldset role="radiogroup">`.
 *
 * A mistake that only the server can find is sent with the page: the message without `hidden`, and `aria-invalid="true"`
 * and `aria-describedby` on the field.
 */
const meta = {
  title: 'Form errors',
  render: ({ form }) => {
    const story = document.createElement('form');
    story.innerHTML = form;
    // The last word on whether the form was sent. Nothing leaves the page.
    story.addEventListener('submit', (event) => {
      event.preventDefault();
      story.querySelector('output')!.textContent = 'Sent';
    });
    attachFormErrors(story);
    return story;
  },
} satisfies Meta<Options>;
export default meta;

type Story = StoryObj<Options>;

const buttons = `
<p><button>Save</button> <button formnovalidate>Cancel</button> <button type="reset">Start again</button></p>
<output></output>`;

export const TwoFields: Story = {
  args: {
    form: `
<p><label for="name">Name</label> <input id="name" name="name" required aria-errormessage="name-error" data-error="Enter a name." /></p>
<p id="name-error" hidden></p>
<p><label for="address">Address</label> <input id="address" name="address" required pattern="https://.+" aria-describedby="address-hint" aria-errormessage="address-error" data-error="Start with https://" /></p>
<p id="address-hint">Where people open your app.</p>
<p id="address-error" hidden></p>
${buttons}`,
  },
};

export const FromTheServer: Story = {
  args: {
    form: `
<p><label for="name">Name</label> <input id="name" name="name" required value="acme" aria-errormessage="name-error" data-error="Enter a name." aria-invalid="true" aria-describedby="name-error" /></p>
<p id="name-error">This name is taken. Try another one.</p>
${buttons}`,
  },
};

export const RadioButtons: Story = {
  args: {
    form: `
<fieldset role="radiogroup" aria-errormessage="who-error" data-error="Choose one of the two.">
<legend>Who can sign up?</legend>
<label><input type="radio" name="who" value="all" required /> Anyone</label>
<label><input type="radio" name="who" value="invited" required /> Invited people</label>
<p id="who-error" hidden></p>
</fieldset>
${buttons}`,
  },
};

export const FieldWithoutMessage: Story = {
  args: {
    form: `
<p><label for="name">Name</label> <input id="name" name="name" required /></p>
${buttons}`,
  },
};
