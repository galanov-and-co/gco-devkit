import type { Preview } from '@storybook/html-vite';

// A test sets it to have a Storybook without a theme switch.
const oneTheme = 'oneTheme' in window;

const preview: Preview = {
  initialGlobals: { text: 'en', ...(!oneTheme && { theme: 'light' }) },
  globalTypes: oneTheme
    ? {}
    : { theme: { toolbar: { items: ['light', { value: 'dark', title: 'Dark' }] } } },
  decorators: [
    (story, { globals }) => {
      document.documentElement.dataset['theme'] = String(globals['theme']);
      document.documentElement.lang = String(globals['text']);
      document.documentElement.dir = globals['text'] === 'ar-XB' ? 'rtl' : 'ltr';
      return story();
    },
  ],
};

export default preview;
