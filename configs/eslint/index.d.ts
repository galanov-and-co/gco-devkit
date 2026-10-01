/**
 * Type definitions for @galanov-and-co/config-eslint
 */

import type { Linter } from 'eslint';

/**
 * Shared `no-restricted-syntax` entries for `portfolio/rules/i18n.md` §4: inline `Intl`
 * constructors, `localeCompare`, and digit strips (`.replace(/\D/…)`, `[^0-9]`,
 * `[^\d]`) that erase native digits; a strip after `toAsciiDigits(…)` passes.
 * `baseJsConfig` and `baseTsConfig` (and so both helpers) turn them on. A block, or a
 * helper's `additionalRules`, declaring its own `no-restricted-syntax` replaces them;
 * spread these into it instead:
 * `'no-restricted-syntax': ['error', ...i18nRestrictedSyntax, ownEntry]`.
 */
export const i18nRestrictedSyntax: ReadonlyArray<{ readonly selector: string; readonly message: string }>;

/** Where a TypeScript config runs: `'web'` (frontend and Worker) or `'mobile'` (React Native). */
export type Platform = 'web' | 'mobile';

/** Options of `createTsConfig`. */
export interface TsConfigOptions {
  /**
   * The project's own `@galanov-and-co/eslint-rules` plugin object. When given, it is
   * registered as `local` and `local/no-physical-direction-class` is turned on for
   * `platform`. Without it, no `local/*` rule is on.
   */
  plugin?: unknown;
  /**
   * `'web'` (default) runs the physical-direction tokens; `'mobile'` runs only the
   * locale-blind case tokens (`uppercase`, `lowercase`, `capitalize`).
   */
  platform?: Platform;
}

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
 * @param additionalRules - Optional rule overrides, applied last
 * @param options - The project's own eslint-rules plugin, and the platform
 * @returns Complete TypeScript config object
 * @throws TypeError for a platform other than `'web'` or `'mobile'`
 */
export function createTsConfig(
  globalsToMerge: Record<string, boolean>,
  tsconfigRootDir: string,
  additionalRules?: Partial<Linter.RulesRecord>,
  options?: TsConfigOptions
): Linter.Config;

/**
 * Helper to create test file config with custom plugin.
 * `local/no-physical-direction-class` is off in it.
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
