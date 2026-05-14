import { createTsConfig, createTestConfig, prettierConfig } from '@galanov-and-co/config-eslint';
import rules from '@galanov-and-co/eslint-rules';
import { defineConfig } from 'eslint/config';
import globals from 'globals';

export default defineConfig([
  {
    ignores: ['node_modules', '.e2e'],
  },

  // ============================================================================
  // TypeScript Config Files (playwright.config.ts, tsconfig.json, etc.)
  // ============================================================================
  {
    ...createTsConfig(globals.node, import.meta.dirname),
    files: ['*.ts'],
  },

  // ============================================================================
  // E2E Test Files — Playwright tests, page objects, utils
  // ============================================================================
  {
    ...createTestConfig(rules, globals.node, import.meta.dirname),
    files: ['**/*.e2e.test.ts', 'page-objects/**/*.ts', 'helpers/**/*.ts'],
  },

  // Prettier last to disable conflicting formatting rules
  prettierConfig,
]);
