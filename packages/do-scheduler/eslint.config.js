import {
  baseJsConfig,
  createTestConfig,
  createTsConfig,
  prettierConfig,
} from '@galanov-and-co/config-eslint';
import local from '@galanov-and-co/eslint-rules';
import { defineConfig } from 'eslint/config';
import globals from 'globals';

// Typed through `test/tsconfig.json`: the fixture worker, the suites, their helpers, the type test and the vitest
// config.
const testProject = {
  parserOptions: {
    project: ['./test/tsconfig.json'],
    tsconfigRootDir: import.meta.dirname,
  },
};

export default defineConfig([
  {
    ignores: ['node_modules', 'dist', 'coverage', '.wrangler'],
  },

  // This config file and any other JavaScript
  baseJsConfig,

  // ============================================================================
  // Package source: runs inside workerd
  // ============================================================================
  {
    ...createTsConfig(globals.worker, import.meta.dirname),
    files: ['src/**/*.ts'],
  },

  // ============================================================================
  // Tests, the fixture worker and the vitest config
  // ============================================================================
  {
    ...createTestConfig(local, globals.worker, import.meta.dirname),
    files: ['test/**/*.ts', 'vitest.config.ts'],
    languageOptions: { globals: { ...globals.worker, ...globals.node }, ...testProject },
  },

  // Prettier last to disable conflicting rules
  prettierConfig,
]);
