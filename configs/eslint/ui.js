/**
 * ESLint for plain CSS websites and UI libraries. A separate entry, because it loads the Astro and Svelte plugins,
 * which a backend project does not have.
 */
import comments from '@eslint-community/eslint-plugin-eslint-comments';
import astro from 'eslint-plugin-astro';
import svelte from 'eslint-plugin-svelte';
import tseslint from 'typescript-eslint';

import { uiPlugin } from './ui-plugin.js';

const FILES = ['**/*.{astro,svelte,ts,tsx}', '**/*.astro/*.{js,ts}'];
/** Stories, tests and settings of a UI library never reach a project, so they may use dev tools. */
const DEV_FILES = [
  '**/*.{stories,test,spec,config}.*',
  '**/.storybook/**',
  '**/{test,tests,visual}/**',
];

const base = [
  ...svelte.configs['flat/base'],
  // Svelte's own compiler checks the accessibility of its markup.
  ...astro.configs['flat/jsx-a11y-recommended'].map((config) =>
    config.rules && !config.files ? { ...config, files: ['**/*.astro'] } : config,
  ),
  {
    files: ['**/*.astro'],
    rules: {
      // A box that scrolls has to take the focus, or the keyboard can't scroll it.
      'astro/jsx-a11y/no-noninteractive-tabindex': [
        'error',
        { roles: ['tabpanel', 'region'], tags: [], allowExpressionValues: true },
      ],
      // A script may fill in the address or text of a link, and a disabled link has no address. The accessibility check
      // on the finished page finds a link that stays empty.
      'astro/jsx-a11y/anchor-has-content': 'off',
      'astro/jsx-a11y/anchor-is-valid': ['error', { aspects: ['invalidHref', 'preferButton'] }],
    },
  },
  {
    files: ['**/*.{astro,svelte}'],
    languageOptions: { parserOptions: { parser: tseslint.parser } },
  },
  { files: ['**/*.{ts,tsx}'], languageOptions: { parser: tseslint.parser } },
  // An exception needs a reason, and goes when it is no longer needed.
  {
    files: FILES,
    plugins: { '@eslint-community/eslint-comments': comments, 'gco-ui': uiPlugin },
    linterOptions: { reportUnusedDisableDirectives: 'error' },
    rules: {
      '@eslint-community/eslint-comments/require-description': [
        'error',
        { ignore: ['eslint-enable', 'eslint-env', 'exported', 'global', 'globals'] },
      ],
    },
  },
  { files: ['**/*.{astro,svelte}'], rules: { 'gco-ui/no-inline-styles': 'error' } },
  {
    files: ['**/*.svelte'],
    rules: {
      'svelte/comment-directive': ['error', { reportUnusedDisableDirectives: true }],
      'gco-ui/describe-markup-exceptions': 'error',
    },
  },
];

/** For the pages of a website: they use only the UI library, one component at a time. */
export function createWebsiteUiConfig({ uiLibrary, approvedPackages = [], nonUiPackages = [] }) {
  if (!uiLibrary) throw new TypeError('Pass the package name of the UI library as `uiLibrary`.');
  return [
    ...base,
    {
      files: FILES,
      rules: {
        'gco-ui/website-imports': ['error', { uiLibrary, approvedPackages, nonUiPackages }],
        'gco-ui/no-native-controls': ['error', { uiLibrary }],
        'gco-ui/no-global-styles': 'error',
      },
    },
  ];
}

/** For a UI library: it knows nothing of a project, and uses only approved packages. */
export function createUiLibraryConfig({ approvedPackages = [] } = {}) {
  return [
    ...base,
    {
      files: FILES,
      ignores: DEV_FILES,
      rules: { 'gco-ui/library-imports': ['error', { approvedPackages }] },
    },
    {
      files: ['**/*.astro'],
      // A panel or dialog puts the cursor in its first field.
      rules: { 'astro/jsx-a11y/no-autofocus': 'off' },
    },
  ];
}
