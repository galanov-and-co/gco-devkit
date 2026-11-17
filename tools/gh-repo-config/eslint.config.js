import { baseJsConfig, prettierConfig } from '@galanov-and-co/config-eslint';
import local from '@galanov-and-co/eslint-rules';
import { defineConfig } from 'eslint/config';

export default defineConfig([
  {
    ignores: ['node_modules'],
  },

  // The validator, its tests and this config: plain Node ES modules
  baseJsConfig,

  // Test files: the shared test-filename rule. It reports only files named like a test.
  {
    files: ['**/*.{js,mjs,cjs}'],
    plugins: { local },
    rules: { 'local/test-filename-pattern': 'error' },
  },

  // Prettier last to disable conflicting rules
  prettierConfig,
]);
