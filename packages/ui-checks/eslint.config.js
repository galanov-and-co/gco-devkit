import { baseJsConfig, createTsConfig, prettierConfig } from '@galanov-and-co/config-eslint';
import { defineConfig } from 'eslint/config';
import globals from 'globals';

export default defineConfig([
  { ignores: ['node_modules', 'dist', 'tests/.stories', 'tests/.runs'] },
  baseJsConfig,
  {
    ...createTsConfig({ ...globals.node, ...globals.browser }, import.meta.dirname),
    files: ['**/*.ts'],
  },
  // At most three parameters; more take an options object.
  { files: ['**/*.ts'], rules: { 'max-params': ['error', 3] } },
  prettierConfig,
]);
