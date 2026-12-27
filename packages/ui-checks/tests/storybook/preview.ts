import type { Preview } from '@storybook/html-vite';

import { storySettings } from '../../src/storybook.ts';

// A test sets it to have a Storybook without a theme switch.
const themes: [string, ...string[]] = 'oneTheme' in window ? ['light'] : ['light', 'dark'];
const { decorators, ...settings } = storySettings({
  themes,
  pseudoText: (text, language) => `${language}[${text}]`,
});

const preview: Preview = {
  ...settings,
  decorators: [
    ...decorators,
    (story, { globals }) => {
      document.documentElement.dataset['theme'] = String(globals['theme'] ?? 'light');
      return story();
    },
  ],
};

export default preview;
