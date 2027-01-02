import type { Meta, StoryObj } from '@storybook/html-vite';

import { attachSuggestions, type Suggestion } from './suggestions.ts';
import './suggestions.stories.css';

const people: Suggestion[] = [
  { value: 'anna@example.com', note: 'Anna Berg' },
  { value: 'anne@example.com', note: 'Anne Lund' },
  { value: 'annika@example.com', note: 'Annika Holm' },
  { value: 'bert@example.com', note: 'Bert Maas' },
];

/**
 * A text field that lists what people may mean while they type. They choose one, or go on typing something new: nothing is
 * highlighted by itself, so Enter sends what they typed. To choose from a fixed list, use the searchable select.
 *
 * It is built on `@github/combobox-nav`, which knows the keys and what a screen reader hears, and on `search-while-typing`,
 * which decides when to ask the server.
 *
 * **HTML it expects**, before `attachSuggestions(input, { find, onerror })` runs: a text field whose `aria-controls` names a
 * `popover="manual"` with `role="listbox"`, and in it a `template` with one `role="option"`. `[data-value]` in it gets the
 * value, `[data-note]` the note.
 *
 * Here, type "ann".
 */
const meta = {
  title: 'Suggestions',
  render: () => {
    const story = document.createElement('form');
    story.dataset['example'] = '';
    story.innerHTML = `
<label>Email <input name="email" aria-controls="people" autocomplete="off" /></label>
<button>Add</button>
<output></output>
<ul id="people" popover="manual" role="listbox" aria-label="People">
  <template>
    <li role="option"><span data-value></span> <small data-note></small></li>
  </template>
</ul>`;
    const input = story.querySelector('input')!;
    const output = story.querySelector('output')!;
    story.addEventListener('submit', (event) => {
      event.preventDefault();
      output.textContent = `Added: ${input.value}`;
    });
    const matches = ({ value }: Suggestion, text: string) => value.startsWith(text.toLowerCase());
    // The field finds its list by the id, so both have to be on the page.
    requestAnimationFrame(() => {
      attachSuggestions(input, {
        // A server would answer here.
        find: (text) =>
          Promise.resolve({ found: people.filter((one) => matches(one, text)), all: true }),
        matches,
        onerror: () => undefined,
      });
    });
    return story;
  },
} satisfies Meta;
export default meta;

export const People: StoryObj = {};
