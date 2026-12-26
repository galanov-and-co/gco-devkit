import type { Preview } from '@storybook/html-vite';

const preview: Preview = {
  tags: ['autodocs'],
  globalTypes: {
    direction: {
      toolbar: {
        title: 'Direction',
        icon: 'transfer',
        items: ['ltr', 'rtl'],
        dynamicTitle: true,
      },
    },
  },
  initialGlobals: { direction: 'ltr' },
  decorators: [
    (story, { globals }) => {
      document.documentElement.dir = String(globals['direction']);
      return story();
    },
  ],
};
export default preview;
