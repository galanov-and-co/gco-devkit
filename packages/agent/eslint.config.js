import { createTsConfig, createTestConfig, prettierConfig } from '@galanov-and-co/config-eslint';
import local from '@galanov-and-co/eslint-rules';
import { defineConfig } from 'eslint/config';
import globals from 'globals';

export default defineConfig([
  {
    // The boundary fixtures break the core's import rules on purpose and sit outside every tsconfig.
    ignores: [
      'node_modules',
      'dist',
      'coverage',
      'tests/boundary/fixtures',
      // Generated from the pinned Codex binary (D14), committed as it comes.
      'src/harnesses/codex/protocol',
    ],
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

  // The contract suite's tiers (D3): `*.contract.test.ts` replays recordings, `*.live.test.ts` calls the vendor;
  // `*.workers.test.ts` runs inside `workerd`.
  // The shared pattern knows unit, integration, e2e and vrt only, and `createTestConfig` sets it after its own
  // `additionalRules`, so the package's pattern is a later block.
  {
    files: ['tests/**/*.ts'],
    rules: {
      'local/test-filename-pattern': [
        'error',
        { pattern: '^.+\\.(unit|integration|contract|live|workers)\\.test\\.ts$' },
      ],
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
