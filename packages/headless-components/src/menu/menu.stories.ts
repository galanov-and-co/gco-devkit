import type { Meta, StoryObj } from '@storybook/html-vite';

import { attachMenu } from './menu.ts';
import './menu.css';
import './menu.stories.css';

interface Item {
  label: string;
  disabled?: boolean;
  items?: Item[];
}
interface Options {
  label: string;
  items: Item[];
}

const popup = (id: string, { label, items }: Options): string => `
<div id="${id}" popover role="menu" aria-label="${label}">
  ${items.map((item, i) => entry(`${id}-${i}`, item)).join('')}
</div>`;

const entry = (id: string, { label, disabled, items }: Item): string => `
<button type="button" role="menuitem" tabindex="-1"${disabled ? ' disabled' : ''}${items ? ` popovertarget="${id}"` : ''}>${label}</button>
${items ? popup(id, { label, items }) : ''}`;

/**
 * A button that opens a list of actions, with or without submenus. Not for choosing a value: use a `select`. Not for a
 * list of links: use a `nav`.
 *
 * It is ours because the lightest libraries that pass our checks are about 20 times as heavy.
 *
 * **HTML it expects**, before `attachMenu(button)` runs:
 *
 * - a `button` whose `popovertarget` names the menu
 * - the menu: `popover role="menu"`, with an `aria-label`
 * - its items: `role="menuitem" tabindex="-1"`, on a `button` or a link; `disabled` skips one
 * - a submenu: another such menu right after its item, whose `popovertarget` names it
 *
 * The script adds `aria-haspopup` and `aria-expanded`. An item's action is its own `click` listener or link.
 */
const meta = {
  title: 'Menu',
  render: ({ label, items }, { id }) => {
    const story = document.createElement('div');
    story.innerHTML = `<button type="button" popovertarget="${id}-menu">${label}</button>${popup(`${id}-menu`, { label, items })}`;
    // Storybook puts the returned element on the page first.
    queueMicrotask(() => attachMenu(story.querySelector('button')!));
    return story;
  },
  args: { label: 'Actions' },
} satisfies Meta<Options>;
export default meta;

type Story = StoryObj<Options>;

export const OneLevel: Story = {
  args: { items: [{ label: 'Rename' }, { label: 'Duplicate' }, { label: 'Delete' }] },
};

export const Submenus: Story = {
  args: {
    items: [
      { label: 'Rename' },
      {
        label: 'Move to',
        items: [
          { label: 'Inbox' },
          { label: 'Shared with me' },
          { label: 'Projects', items: [{ label: 'Website' }, { label: 'Mobile app' }] },
          { label: 'Archive' },
        ],
      },
      { label: 'Delete' },
    ],
  },
};

export const DisabledItem: Story = {
  args: {
    items: [{ label: 'Rename' }, { label: 'Duplicate', disabled: true }, { label: 'Delete' }],
  },
};

/** Taller than the window: it scrolls. */
export const LongList: Story = {
  args: { items: Array.from({ length: 40 }, (_, i) => ({ label: `Version ${i + 1}` })) },
};

/** For the tests: `attachMenu` runs again on the same button, as after a page transition. */
export const CalledTwice: Story = {
  ...OneLevel,
  tags: ['!dev', '!autodocs'],
  render: (args, context) => {
    const story = meta.render(args, context);
    queueMicrotask(() => attachMenu(story.querySelector('button')!));
    return story;
  },
};
