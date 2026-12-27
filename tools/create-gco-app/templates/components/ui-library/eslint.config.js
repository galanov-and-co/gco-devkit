import { baseJsConfig, createTsConfig, prettierConfig } from '@galanov-and-co/config-eslint';
import { createUiLibraryConfig } from '@galanov-and-co/config-eslint/ui';
import { defineConfig } from 'eslint/config';
import globals from 'globals';

export default defineConfig([
  { ignores: ['.astro', '.visual', 'generated', 'storybook-static', 'test-results'] },
  baseJsConfig,
  { ...createTsConfig(globals.browser, import.meta.dirname), files: ['**/*.ts'] },
  ...createUiLibraryConfig({ approvedPackages: ['@fontsource', '@galanov-and-co/i18n'] }),
  prettierConfig,
]);
