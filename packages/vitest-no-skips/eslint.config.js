import { baseJsConfig, createTsConfig, prettierConfig } from '@galanov-and-co/config-eslint';
import { defineConfig } from 'eslint/config';
import globals from 'globals';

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
  // `tests/` and the vitest config sit outside `tsconfig.json`'s `src/**/*` include, so they
  // are typed against `tsconfig.test.json` via the classic `project` option.
  // No `createTestConfig`: it needs the @galanov-and-co/eslint-rules plugin, whose own test
  // run uses this package's reporter, and a dependency each way is a workspace cycle that
  // `pnpm -r run` refuses. Like configs/eslint, a dependency of eslint-rules lints without it,
  // so this package's tests go without `local/test-filename-pattern`, the one rule it adds.
  {
    ...createTsConfig(globals.node, import.meta.dirname),
    files: ['tests/**/*.ts', 'vitest.config.ts'],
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
