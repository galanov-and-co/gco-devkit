import {
  baseJsConfig,
  createTsConfig,
  createTestConfig,
  prettierConfig,
} from '@galanov-and-co/config-eslint';
import rules from '@galanov-and-co/eslint-rules';
import { defineConfig } from 'eslint/config';
import astro from 'eslint-plugin-astro';
import jsxA11y from 'eslint-plugin-jsx-a11y';
import react from 'eslint-plugin-react';
import reactHooks from 'eslint-plugin-react-hooks';
import globals from 'globals';
import tseslint from 'typescript-eslint';

const frontendTsConfig = createTsConfig(globals.browser, import.meta.dirname, {
  // Frontend-specific override for React attributes
  '@typescript-eslint/no-misused-promises': ['error', { checksVoidReturn: { attributes: false } }],
});

export default defineConfig([
  {
    ignores: [
      'dist',
      'build',
      'coverage',
      '.astro',
      'node_modules',
      '.integration-tests',
      '.unit-tests',
      '.e2e',
      '.vrt',
      '.a11y',
      '.performance',
      '.lighthouseci',
      '.seo',
      '.compliance-reports',
      '.wrangler',
      'src/generated/**/*',
    ],
  },

  // ============================================================================
  // Module boundary enforcement (modulith architecture)
  // ============================================================================
  {
    files: ['src/**/*.{ts,tsx,astro}'],
    plugins: { local: rules },
    rules: {
      // allowedInfraModules: [] -- add infrastructure modules here
      // Example: allowedInfraModules: ['auth'] for a cross-cutting auth module
      'local/module-boundary': ['error', { allowedInfraModules: [] }],
    },
  },

  // ============================================================================
  // JavaScript (config files, scripts)
  // ============================================================================
  baseJsConfig,

  // ============================================================================
  // TypeScript (type-aware, browser globals, JSX support)
  // ============================================================================
  {
    ...frontendTsConfig,
    languageOptions: {
      ...frontendTsConfig.languageOptions,
      parserOptions: {
        ...frontendTsConfig.languageOptions.parserOptions,
        ecmaFeatures: { jsx: true },
      },
    },
  },

  // ============================================================================
  // Astro files
  // ============================================================================
  ...astro.configs.recommended,

  // ============================================================================
  // TypeScript in Astro <script> tags
  // ============================================================================
  {
    files: ['**/*.astro/*.ts'],
    extends: [...tseslint.configs.recommendedTypeChecked],
    languageOptions: {
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
      globals: { ...globals.browser },
    },
    rules: { '@typescript-eslint/no-floating-promises': 'error' },
  },

  // ============================================================================
  // React/JSX (recommended rules, hooks, accessibility)
  // ============================================================================
  {
    files: ['**/*.{jsx,tsx}'],
    plugins: {
      react,
      'react-hooks': reactHooks,
      'jsx-a11y': jsxA11y,
    },
    languageOptions: {
      parserOptions: {
        ecmaFeatures: {
          jsx: true,
        },
      },
    },
    settings: { react: { version: '19' } },
    rules: {
      ...react.configs.recommended.rules,
      ...reactHooks.configs.recommended.rules,
      'react/react-in-jsx-scope': 'off',
      'react/prop-types': 'off',
      'jsx-a11y/alt-text': 'error',
      'jsx-a11y/anchor-has-content': 'error',
      'jsx-a11y/anchor-is-valid': 'error',
      'jsx-a11y/aria-props': 'error',
      'jsx-a11y/aria-proptypes': 'error',
      'jsx-a11y/aria-unsupported-elements': 'error',
      'jsx-a11y/heading-has-content': 'error',
      'jsx-a11y/img-redundant-alt': 'error',
      'jsx-a11y/no-redundant-roles': 'error',
      'jsx-a11y/role-has-required-aria-props': 'error',
      'jsx-a11y/role-supports-aria-props': 'error',
    },
  },

  // ============================================================================
  // Test Files (test filename pattern enforcement)
  // ============================================================================
  {
    ...createTestConfig(rules, globals.browser, import.meta.dirname),
    files: ['**/*.{test,spec}.{ts,js}'],
  },

  // Prettier last to disable conflicting rules
  prettierConfig,
]);
