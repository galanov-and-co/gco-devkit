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
  // are typed against `tsconfig.test.json` via the classic `project` option. They take the
  // source rules without the `local` plugin (`createTestConfig`): `@galanov-and-co/eslint-rules`
  // devDepends on this package, so depending on it here would make a workspace cycle.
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
