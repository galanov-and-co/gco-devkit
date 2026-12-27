import { pseudoText } from '@galanov-and-co/i18n/pseudo';
import { storySettings } from '@galanov-and-co/ui-checks/storybook';
import addonA11y from '@storybook/addon-a11y';
import addonDocs from '@storybook/addon-docs';
import { definePreview } from '@storybook-astro/framework';

import type { CheckedPreview } from './checked-preview.ts';

// The order of the layers comes first, as on a page.
import '../src/styles/layers.css';
import '../src/styles/tokens.css';
import '../src/fonts/fonts.css';
import '../src/styles/base.css';
import './docs.css';

// The build also loads this file in Node, which has no page: the add-on can't load there.
const inBrowser = typeof document !== 'undefined';
const pseudoStates = inBrowser ? [(await import('storybook-addon-pseudo-states')).default()] : [];

const preview = definePreview({
  addons: [addonA11y(), addonDocs(), ...pseudoStates],
  ...storySettings({ themes: ['light'], pseudoText }),
  parameters: { docs: { story: { height: '12rem' } } },
  tags: ['autodocs'],
});

export default preview as unknown as CheckedPreview;
