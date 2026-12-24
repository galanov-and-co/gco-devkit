import { baseJsConfig, prettierConfig } from '@galanov-and-co/config-eslint';
import { defineConfig } from 'eslint/config';

export default defineConfig([
  {
    ignores: ['node_modules', 'tests/**/.build', 'tests/vrt/.vrt'],
  },

  // The scripts, the tests and the Playwright config
  baseJsConfig,

  // Prettier last to disable conflicting rules
  prettierConfig,
]);
