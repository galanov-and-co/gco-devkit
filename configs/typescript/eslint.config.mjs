import { baseJsConfig, createTsConfig, prettierConfig } from '@galanov-and-co/config-eslint';
import { defineConfig } from 'eslint/config';
import globals from 'globals';

export default defineConfig([
  {
    ignores: ['node_modules'],
  },

  // The shipped config and any other JavaScript
  baseJsConfig,

  // The hand-written type declarations, typed against this package's `tsconfig.json`
  {
    ...createTsConfig(globals.node, import.meta.dirname),
    files: ['**/*.ts'],
  },

  // Prettier last to disable conflicting rules
  prettierConfig,
]);
