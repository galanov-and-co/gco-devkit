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

  // Package source
  {
    ...createTsConfig(globals.node, import.meta.dirname),
    files: ['src/**/*.ts'],
  },

  // Tests and the vitest config sit outside tsconfig.json's `src/**/*` include, so they are
  // pointed at tsconfig.test.json explicitly.
  {
    ...createTestConfig(local, globals.node, import.meta.dirname),
    files: ['tests/**/*.ts', 'vitest.*.ts'],
    languageOptions: {
      globals: globals.node,
      parserOptions: {
        project: ['./tsconfig.test.json'],
        tsconfigRootDir: import.meta.dirname,
      },
    },
  },

  // Prettier last to disable conflicting rules
  prettierConfig,
]);
