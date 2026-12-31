import type { Meta, StoryObj } from '@storybook/html-vite';

import { attachSearchableSelect } from './searchable-select.ts';
import './searchable-select.stories.css';

interface Options {
  names: readonly string[];
  chosen: string;
}

/**
 * One value from a list that is too long to read through: more than about eight. For a shorter one use the browser's own
 * `select`. The list opens at once, with the chosen value in sight. On a phone the keyboard waits until people tap the search.
 *
 * It is built on `@github/combobox-nav`, which knows what a screen reader hears and which keys a text field needs itself.
 *
 * **HTML it expects**, before `attachSearchableSelect(button, onpick)` runs: a button whose `popovertarget` names a popover
 * with a search field, a `role="status"` for "Nothing found" and a `role="listbox"`. The options may come later.
 */
const meta = {
  title: 'Searchable select',
  render: ({ names, chosen }) => {
    const story = document.createElement('div');
    story.dataset['example'] = '';
    story.innerHTML = `
<span id="label">City</span>
<button type="button" popovertarget="cities" aria-labelledby="label value"><span id="value"></span></button>
<div id="cities" popover role="dialog" aria-labelledby="label">
  <input type="search" aria-label="Search" autocomplete="off" />
  <p role="status" data-nothing="Nothing found"></p>
  <ul role="listbox" aria-labelledby="label"></ul>
</div>`;
    const button = story.querySelector('button')!;
    const list = story.querySelector('ul')!;
    list.append(
      ...names.map((name, index) => {
        const option = document.createElement('li');
        option.role = 'option';
        option.id = `city-${index}`;
        option.textContent = name;
        return option;
      }),
    );
    const show = (option: HTMLElement) => {
      list.querySelector('[aria-current]')?.removeAttribute('aria-current');
      option.setAttribute('aria-current', 'true');
      story.querySelector('#value')!.textContent = option.textContent;
    };
    show(list.children[names.indexOf(chosen)] as HTMLElement);
    // The button finds its popover by the id, so both have to be on the page.
    requestAnimationFrame(() => {
      attachSearchableSelect(button, show);
    });
    return story;
  },
} satisfies Meta<Options>;
export default meta;

type Story = StoryObj<Options>;

const cities =
  'Amsterdam, Athens, Bangkok, Berlin, Bogotá, Cairo, Đà Nẵng, Den Haag, Hà Nội, İstanbul, Lagos, Lima, London, Madrid, Oslo, Paris, São Paulo, Seoul, Sydney, Tokyo, Vienna, Zürich';

export const Cities: Story = { args: { names: cities.split(', '), chosen: 'Seoul' } };

export const FiveHundred: Story = {
  args: { names: Array.from({ length: 500 }, (_, at) => `Role ${at + 1}`), chosen: 'Role 480' },
};
