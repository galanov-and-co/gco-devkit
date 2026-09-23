/**
 * Type definitions for @galanov-and-co/config-eslint
 */

import type { Linter } from 'eslint';

/**
 * Base JavaScript configuration for config files and scripts.
 * Includes JS recommendations and import ordering through eslint-plugin-import-x
 * (registered as `import-x`; rules `import-x/order`, `import-x/no-unresolved`).
 */
export const baseJsConfig: Linter.Config;

/**
 * TypeScript type-checked configuration with Promise plugin and import ordering
 * through eslint-plugin-import-x (registered as `import-x`).
 * Projects must provide languageOptions.parserOptions with projectService and globals.
 */
export const baseTsConfig: Linter.Config;

/**
 * Prettier conflict resolution config.
 * Always apply this last in your config array.
 */
export const prettierConfig: Linter.Config;

/**
 * Helper to create TypeScript config with project-specific globals.
 *
 * @param globalsToMerge - Runtime-specific globals (e.g., globals.browser, globals.serviceworker)
 * @param tsconfigRootDir - Root directory for tsconfig (use import.meta.dirname)
 * @param additionalRules - Optional rule overrides
 * @returns Complete TypeScript config object
 */
export function createTsConfig(
  globalsToMerge: Record<string, boolean>,
  tsconfigRootDir: string,
  additionalRules?: Partial<Linter.RulesRecord>
): Linter.Config;

/**
 * Helper to create test file config with custom plugin.
 *
 * @param localPlugin - Custom ESLint plugin (e.g., @packages/eslint-local)
 * @param globalsToMerge - Runtime-specific globals
 * @param tsconfigRootDir - Root directory for tsconfig
 * @param additionalRules - Optional rule overrides
 * @returns Complete test config object with local plugin
 */
export function createTestConfig(
  localPlugin: unknown,
  globalsToMerge: Record<string, boolean>,
  tsconfigRootDir: string,
  additionalRules?: Partial<Linter.RulesRecord>
): Linter.Config;
