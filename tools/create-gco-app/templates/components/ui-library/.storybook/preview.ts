import addonA11y from '@storybook/addon-a11y';
import addonDocs from '@storybook/addon-docs';
import { definePreview } from '@storybook-astro/framework';

import type { CheckedPreview } from './checked-preview.ts';
import type { TextLanguage } from './pseudo-text.ts';

// The order of the layers comes first, as on a page.
import '../src/styles/layers.css';
import '../src/styles/tokens.css';
import '../src/fonts/fonts.css';
import '../src/styles/base.css';
import './docs.css';

// The build also loads this file in Node, which has no page: neither of these can load there.
const inBrowser = typeof document !== 'undefined';
const pseudoStates = inBrowser ? [(await import('storybook-addon-pseudo-states')).default()] : [];
const showTextAs = inBrowser ? (await import('./pseudo-text.ts')).showTextAs : undefined;

const preview = definePreview({
  addons: [addonA11y(), addonDocs(), ...pseudoStates],
  globalTypes: {
    theme: {
      toolbar: { title: 'Theme', icon: 'contrast', items: ['light'], dynamicTitle: true },
    },
    text: {
      toolbar: {
        title: 'Text',
        icon: 'globe',
        items: [
          { value: 'en', title: 'English' },
          { value: 'en-XA', title: 'Longer, accented' },
          { value: 'ar-XB', title: 'Right to left' },
        ],
        dynamicTitle: true,
      },
    },
  },
  parameters: { docs: { story: { height: '12rem' } } },
  initialGlobals: { theme: 'light', text: 'en' },
  tags: ['autodocs'],
  decorators: [
    (story, { globals }): unknown => {
      const root = inBrowser && document.getElementById('storybook-root');
      if (root) showTextAs?.(globals['text'] as TextLanguage, root);
      return story();
    },
  ],
});

export default preview as unknown as CheckedPreview;
