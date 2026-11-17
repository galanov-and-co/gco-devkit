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

  // The viewer script runs in the browser page `sheet.html` loads it into: browser globals only,
  // with the Node globals `baseJsConfig` sets turned off.
  {
    files: ['src/viewer/**/*.js'],
    languageOptions: {
      globals: {
        ...Object.fromEntries(Object.keys(globals.node).map((name) => [name, 'off'])),
        ...globals.browser,
      },
    },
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

  // Prettier last to disable conflicting rules
  prettierConfig,
]);
