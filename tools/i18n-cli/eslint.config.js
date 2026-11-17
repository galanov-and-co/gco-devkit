import {
  baseJsConfig,
  createTestConfig,
  createTsConfig,
  prettierConfig,
} from '@galanov-and-co/config-eslint';
import local from '@galanov-and-co/eslint-rules';
import { defineConfig } from 'eslint/config';
import globals from 'globals';

// Typed through `test/tsconfig.json`, which covers `test/`, `bench/`, `drill/` and the vitest config.
const testProject = {
  parserOptions: {
    project: ['./test/tsconfig.json'],
    tsconfigRootDir: import.meta.dirname,
  },
};

export default defineConfig([
  {
    // The fixtures are build output the tests read as data.
    ignores: ['node_modules', 'dist', 'coverage', 'test/fixtures'],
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
  // Bench and drill
  // ============================================================================
  // They sit outside `tsconfig.json`'s `src/**/*` include, so they are typed against `test/tsconfig.json`
  // via the classic `project` option.
  {
    ...createTsConfig(globals.node, import.meta.dirname),
    files: ['bench/**/*.ts', 'drill/**/*.ts'],
    languageOptions: { globals: globals.node, ...testProject },
  },

  // ============================================================================
  // Tests and the vitest config
  // ============================================================================
  {
    ...createTestConfig(local, globals.node, import.meta.dirname),
    files: ['test/**/*.ts', 'vitest.*.ts'],
    languageOptions: { globals: globals.node, ...testProject },
  },

  // Prettier last to disable conflicting rules
  prettierConfig,
]);
