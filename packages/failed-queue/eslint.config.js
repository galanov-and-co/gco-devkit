import {
  baseJsConfig,
  createTestConfig,
  createTsConfig,
  prettierConfig,
} from '@galanov-and-co/config-eslint';
import local from '@galanov-and-co/eslint-rules';
import { defineConfig } from 'eslint/config';
import globals from 'globals';

export default defineConfig([
  {
    ignores: ['node_modules', 'dist', 'coverage'],
  },

  // This config file and any other JavaScript
  baseJsConfig,

  // Package source: runs in a Worker
  {
    ...createTsConfig(globals.worker, import.meta.dirname),
    files: ['src/**/*.ts'],
  },

  // Tests and the vitest config: run in Node, typed through `tests/tsconfig.json`
  {
    ...createTestConfig(local, globals.node, import.meta.dirname),
    files: ['tests/**/*.ts', 'vitest.config.ts'],
    languageOptions: {
      globals: globals.node,
      parserOptions: {
        project: ['./tests/tsconfig.json'],
        tsconfigRootDir: import.meta.dirname,
      },
    },
  },

  // At most three parameters; more take an options object (portfolio/rules/code-style.md §1).
  {
    files: ['src/**/*.ts', 'tests/**/*.ts'],
    rules: { 'max-params': ['error', 3] },
  },

  // Prettier last to disable conflicting rules
  prettierConfig,
]);
