import { defineConfig } from 'eslint/config';
import globals from 'globals';

import { baseJsConfig, createTsConfig, prettierConfig } from './index.js';

export default defineConfig([
  {
    // `test-fixtures` holds deliberate rule violations that `index.unit.test.js` lints with the preset.
    ignores: ['node_modules', 'test-fixtures'],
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
