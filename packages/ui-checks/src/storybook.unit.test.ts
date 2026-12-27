import { expect, it } from 'vitest';

import { storySettings } from './storybook.ts';

const pseudoText = (text: string) => text;

it('loads in Node, where the build of a Storybook reads the preview file too', () => {
  const { decorators } = storySettings({ themes: ['light'], pseudoText });
  expect(decorators[0]!(() => 'the story', { globals: { text: 'en-XA' } })).toBe('the story');
});

it('has a switch for the theme only where there is a choice', () => {
  const settings = (...themes: [string, ...string[]]) => storySettings({ themes, pseudoText });
  expect(settings('light').initialGlobals).toEqual({ text: 'en' });
  expect(settings('light', 'dark')).toMatchObject({
    initialGlobals: { text: 'en', theme: 'light' },
    globalTypes: { theme: { toolbar: { items: ['light', 'dark'] } } },
  });
});
