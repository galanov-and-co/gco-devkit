import { expect, waitFor } from 'storybook/test';

import preview from '../../../.storybook/preview.ts';
import LanguagePicker from './LanguagePicker.astro';

const meta = preview.meta({
  title: 'Components/Language picker',
  component: LanguagePicker,
  parameters: { docs: { story: { height: '30rem' } } }, // room for the open list
  args: {
    label: 'Language',
    searchLabel: 'Search languages',
    emptyText: 'No language matches',
    matchTable:
      'en,de,ar,ja,fr|ar2Arab;de1;en0;fr4;hiDeva,Latn:-1;ht-5,*:-5;ja3Jpan;ara>ar;arb>ar;deu>de;eng>en;fra>fr;fre>fr;ger>de;hat>ht;hin>hi;jpn>ja',
    rows: [
      { tag: 'en', own: 'English', name: 'English', dir: 'ltr', href: '#en', current: true },
      { tag: 'ar', own: 'العربية', name: 'Arabic', dir: 'rtl', href: '#ar', current: false },
      { tag: 'fr', own: 'Français', name: 'French', dir: 'ltr', href: '#fr', current: false },
      { tag: 'de', own: 'Deutsch', name: 'German', dir: 'ltr', href: '#de', current: false },
      { tag: 'ja', own: '日本語', name: 'Japanese', dir: 'ltr', href: '#ja', current: false },
    ],
  },
});

export const Closed = meta.story();

export const Open = meta.story({
  play: ({ canvasElement }) => {
    canvasElement.querySelector('button')?.click();
  },
});

export const NothingFound = meta.story({
  play: async ({ canvasElement }) => {
    const button = canvasElement.querySelector('button');
    await waitFor(() => expect(button).toHaveAttribute('aria-expanded')); // the script is there
    button?.click();
    const search = canvasElement.querySelector('input');
    if (search === null) return;
    search.value = 'xyz';
    search.dispatchEvent(new Event('input', { bubbles: true }));
  },
});
