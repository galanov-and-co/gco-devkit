import type { Preview } from '@storybook/html-vite';

const preview: Preview = {
  initialGlobals: { theme: 'light', text: 'en' },
  globalTypes: {
    theme: { toolbar: { items: ['light', { value: 'dark', title: 'Dark' }] } },
  },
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
