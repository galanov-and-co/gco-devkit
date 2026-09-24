/**
 * Shared ESLint Configuration
 *
 * Provides composable ESLint configurations for strict TypeScript projects.
 * Includes base configs for JavaScript, TypeScript, and helper functions
 * for creating project-specific configurations.
 */

import js from '@eslint/js';
import prettier from 'eslint-config-prettier';
import importX from 'eslint-plugin-import-x';
import promise from 'eslint-plugin-promise';
import globals from 'globals';
import tseslint from 'typescript-eslint';

/**
 * Base JavaScript configuration for config files and scripts.
 * Includes: JS recommendations + import ordering
 */
export const baseJsConfig = {
  files: ['**/*.{js,cjs,mjs}'],
  extends: [js.configs.recommended],
  languageOptions: {
    globals: { ...globals.node },
  },
  plugins: { 'import-x': importX },
  rules: {
    'import-x/no-unresolved': 'off',
    'import-x/order': [
      'warn',
      {
        'newlines-between': 'always',
        groups: [
          ['builtin', 'external'],
          ['internal'],
          ['parent', 'sibling', 'index'],
        ],
        alphabetize: { order: 'asc', caseInsensitive: true },
      },
    ],
  },
};

/**
 * TypeScript type-checked configuration with Promise plugin and import ordering.
 * Apply to: **\/*.{ts,tsx}
 *
 * Projects MUST provide languageOptions.parserOptions with:
 * - projectService: true
 * - tsconfigRootDir: import.meta.dirname
 * - globals: appropriate for runtime (browser, serviceworker, etc.)
 */
export const baseTsConfig = {
  files: ['**/*.{ts,tsx}'],
  extends: [
    ...tseslint.configs.recommendedTypeChecked,
    ...tseslint.configs.stylisticTypeChecked,
  ],
  plugins: {
    promise,
    'import-x': importX,
  },
  rules: {
    // Type hygiene
    '@typescript-eslint/consistent-type-imports': 'warn',
    '@typescript-eslint/no-floating-promises': 'error',
    '@typescript-eslint/no-misused-promises': 'error',
    '@typescript-eslint/prefer-nullish-coalescing': 'off',

    // Promise handling
    ...promise.configs.recommended.rules,

    // Import ordering
    'import-x/no-unresolved': 'off',
    'import-x/order': [
      'warn',
      {
        'newlines-between': 'always',
        groups: [
          ['builtin', 'external'],
          ['internal'],
          ['parent', 'sibling', 'index'],
        ],
        alphabetize: { order: 'asc', caseInsensitive: true },
      },
    ],
  },
};

/**
 * Prettier conflict resolution.
 * ALWAYS apply this LAST in your config array.
 */
export const prettierConfig = prettier;

/**
 * Helper to create TypeScript config with project-specific globals.
 *
 * @param {Object} globalsToMerge - Runtime-specific globals (e.g., globals.browser, globals.serviceworker)
 * @param {string} tsconfigRootDir - Root directory for tsconfig (use import.meta.dirname)
 * @param {Object} additionalRules - Optional rule overrides
 * @returns {Object} Complete TypeScript config object
 */
export function createTsConfig(globalsToMerge, tsconfigRootDir, additionalRules = {}) {
  return {
    ...baseTsConfig,
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir,
      },
      globals: globalsToMerge,
    },
    rules: {
      ...baseTsConfig.rules,
      ...additionalRules,
    },
  };
}

/**
 * Helper to create test file config with custom plugin.
 *
 * @param {Object} localPlugin - Custom ESLint plugin (e.g., @packages/eslint-local)
 * @param {Object} globalsToMerge - Runtime-specific globals
 * @param {string} tsconfigRootDir - Root directory for tsconfig
 * @param {Object} additionalRules - Optional rule overrides
 * @returns {Object} Complete test config object with local plugin
 */
export function createTestConfig(localPlugin, globalsToMerge, tsconfigRootDir, additionalRules = {}) {
  return {
    ...createTsConfig(globalsToMerge, tsconfigRootDir, additionalRules),
    plugins: {
      ...baseTsConfig.plugins,
      local: localPlugin,
    },
    rules: {
      ...baseTsConfig.rules,
      ...additionalRules,
      'local/test-filename-pattern': 'error',
    },
  };
}
