import {
  baseJsConfig,
  createTestConfig,
  createTsConfig,
  prettierConfig,
} from '@galanov-and-co/config-eslint';
import local from '@galanov-and-co/eslint-rules';
import { defineConfig } from 'eslint/config';
import globals from 'globals';

const tests = ['src/**/*.test.ts'];

export default defineConfig([
  {
    ignores: ['node_modules', 'dist', 'coverage'],
  },

  // This config file and any other JavaScript
  baseJsConfig,

  // ============================================================================
  // Package source
  // ============================================================================
  {
    ...createTsConfig(globals.node, import.meta.dirname),
    files: ['src/**/*.ts'],
    ignores: tests,
  },

  // ============================================================================
  // Tests and the vitest config
  // ============================================================================
  // The vitest config sits outside `tsconfig.json`'s `src/**/*` include, so these files
  // are typed against `tsconfig.test.json` via the classic `project` option.
  {
    ...createTestConfig(local, globals.node, import.meta.dirname),
    files: [...tests, 'vitest.config.ts'],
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
