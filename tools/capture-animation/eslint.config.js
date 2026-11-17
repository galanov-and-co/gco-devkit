import { baseJsConfig, createTsConfig, prettierConfig } from '@galanov-and-co/config-eslint';
import { defineConfig } from 'eslint/config';
import globals from 'globals';

export default defineConfig([
  {
    ignores: ['node_modules', 'dist'],
  },

  // This config file and any other JavaScript
  baseJsConfig,

  // Package source
  {
    ...createTsConfig(globals.node, import.meta.dirname),
    files: ['src/**/*.ts'],
  },

  // Prettier last to disable conflicting rules
  prettierConfig,
]);
