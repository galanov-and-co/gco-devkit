import {
  baseJsConfig,
  createTestConfig,
  createTsConfig,
  prettierConfig,
} from '@galanov-and-co/config-eslint';
import { defineConfig } from 'eslint/config';
import globals from 'globals';

// This package is the plugin: lint its tests with its own build, which `prepare` writes on install.
import local from './dist/plugin/index.js';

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
  },

  // ============================================================================
  // Tests
  // ============================================================================
  // `tests/` and the vitest config sit outside `tsconfig.json`'s `src/**/*` include, so the
  // default project-service discovery (which only walks up to the nearest `tsconfig.json`)
  // never finds them. Point these files at `tsconfig.test.json` explicitly via the classic
  // `project` option instead of `projectService`.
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

  // vitest also runs `tests/**/*.test.js`: hold those to the same test-filename rule
  {
    files: ['tests/**/*.js'],
    plugins: { local },
    rules: { 'local/test-filename-pattern': 'error' },
  },

  // Prettier last to disable conflicting rules
  prettierConfig,
]);
