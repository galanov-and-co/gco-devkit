import { baseJsConfig, prettierConfig } from '@galanov-and-co/config-eslint';
import { defineConfig } from 'eslint/config';

export default defineConfig([
  {
    ignores: ['node_modules'],
  },

  // The validator, its tests and this config: plain Node ES modules
  baseJsConfig,

  // Prettier last to disable conflicting rules
  prettierConfig,
]);
