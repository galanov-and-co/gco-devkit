import { createTsConfig, createTestConfig, prettierConfig } from '@galanov-and-co/config-eslint';
import local from '@galanov-and-co/eslint-rules';
import { defineConfig } from 'eslint/config';
import globals from 'globals';

export default defineConfig([
  {
    ignores: ['node_modules', 'dist', 'coverage'],
  },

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
  // `tests/` sits outside `tsconfig.json`'s `src/**/*` include, so the
  // default project-service discovery (which only walks up to the nearest
  // `tsconfig.json`) never finds it. Point these files at `tsconfig.test.json`
  // explicitly via the classic `project` option instead of `projectService`.
  {
    ...createTestConfig(local, globals.node, import.meta.dirname),
    files: ['tests/**/*.ts'],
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
