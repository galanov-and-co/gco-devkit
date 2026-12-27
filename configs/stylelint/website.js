/** Stylelint configuration for the pages of a website: they arrange components and never restyle them. */
import { shared } from './shared.js';

const ARRANGE = [
  '/^--/',
  'display',
  '/^flex/',
  '/^grid/',
  'gap',
  'row-gap',
  'column-gap',
  '/^(align|justify|place)-/',
  'order',
  '/^margin/',
  '/^padding/',
  '/^(min-|max-)?(inline-size|block-size|width|height)$/',
  'columns',
  'column-width',
  'aspect-ratio',
  'object-fit',
  'visibility',
  'position',
  '/^inset/',
  'top',
  'bottom',
  'z-index',
  '/^overflow/',
  '/^container/',
  'text-align',
  '/^scroll-/',
];

/** @param {{ tokens: string }} options */
export default function website({ tokens }) {
  const config = shared(tokens);
  return {
    ...config,
    rules: {
      ...config.rules,
      'gco-ui/vendor-import-layer': 'never',
      'property-allowed-list': [
        [...ARRANGE, 'color', 'background', 'background-color'],
        { message: 'Move "%s" into the UI library: pages only arrange.' },
      ],
      'declaration-property-value-allowed-list': [
        {
          '/^(color|background|background-color)$/': [
            '/^(var\\(--color-[\\w-]+\\)|transparent|inherit|currentcolor|none)$/',
          ],
        },
        { message: 'Use a colour token, such as var(--color-text), for "%s".' },
      ],
      'selector-pseudo-class-disallowed-list': [
        ['global'],
        { message: 'Change the component in the UI library instead of using :global.' },
      ],
    },
  };
}
