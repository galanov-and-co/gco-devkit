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
 * Shared `no-restricted-syntax` entries for `portfolio/rules/i18n.md` §4: no inline
 * `Intl` constructor, no `localeCompare`, no digit strip that erases native
 * digits. Format, sort and normalize through `@galanov-and-co/i18n` instead.
 *
 * Flat config replaces a rule's options wholesale: a later block that declares its own
 * `no-restricted-syntax` for the same files drops these, and so does one passed in
 * `createTsConfig`'s `additionalRules`. Spread them into its own entries instead:
 *
 *   'no-restricted-syntax': ['error', ...i18nRestrictedSyntax, { selector, message }]
 */
const INTL_CONSTRUCTORS =
  'Collator|DateTimeFormat|DisplayNames|DurationFormat|ListFormat|Locale|NumberFormat|PluralRules|RelativeTimeFormat|Segmenter';

const INTL_MESSAGE =
  'Inline `Intl` constructor. Format and sort through `@galanov-and-co/i18n` with an explicit locale; never construct `Intl` objects inline (portfolio/rules/i18n.md §4).';

// `Intl` itself, or reached through `globalThis`.
const INTL_OBJECT =
  ":matches([callee.object.name='Intl'], [callee.object.object.name='globalThis'][callee.object.property.name='Intl'])";

// A `replace`/`replaceAll` call whose receiver is `toAsciiDigits(…)` (or `i18n.toAsciiDigits(…)`):
// native digits are already ASCII, so the strip that follows is the documented remedy.
const AFTER_TO_ASCII_DIGITS =
  "CallExpression[callee.property.name=/^replace(?:All)?$/]:matches([callee.object.callee.name='toAsciiDigits'], [callee.object.callee.property.name='toAsciiDigits'])";

const DIGIT_STRIP_MESSAGE =
  'This strip erases Persian, Arabic-Indic and other native digits along with the non-digits. Normalize first with `toAsciiDigits` from `@galanov-and-co/i18n`, then strip (portfolio/rules/i18n.md §4).';

export const i18nRestrictedSyntax = Object.freeze([
  { selector: `NewExpression[callee.type='MemberExpression']${INTL_OBJECT}`, message: INTL_MESSAGE },
  {
    selector: `CallExpression[callee.type='MemberExpression']${INTL_OBJECT}[callee.property.name=/^(?:${INTL_CONSTRUCTORS})$/]`,
    message: INTL_MESSAGE,
  },
  {
    selector: "CallExpression[callee.property.name='localeCompare']",
    message:
      'Without a locale, `localeCompare` resolves against the runtime locale, so order differs between a Worker and Node; with one, it still bypasses the shared comparator. Sort with `createComparator(locale)` from `@galanov-and-co/i18n`, or a code-unit comparator for ASCII identifiers (portfolio/rules/i18n.md §4).',
  },
  {
    selector: `CallExpression[callee.property.name=/^replace(?:All)?$/][arguments.0.regex.pattern=/\\\\D/]:not(${AFTER_TO_ASCII_DIGITS})`,
    message: DIGIT_STRIP_MESSAGE,
  },
  {
    // A negated class keeping digits (`[^0-9]`, `[^\d]`, `[^0-9.]`, `[^\d\s]`) and no
    // letters: a slug class such as `[^a-z0-9-]` is not a digit strip. Not as the pattern
    // of a strip after `toAsciiDigits`.
    selector: `Literal[regex.pattern=/\\[\\^(?:\\\\.|[^\\]a-zA-Z\\\\])*(?:0-9|\\\\d)(?:\\\\.|[^\\]a-zA-Z\\\\])*\\]/]:not(${AFTER_TO_ASCII_DIGITS} > Literal)`,
    message: DIGIT_STRIP_MESSAGE,
  },
]);

/**
 * `no-physical-direction-class` options per platform. Web (frontend and Worker) runs
 * the physical-direction tokens; React Native mirrors physical styles once
 * `I18nManager` is set, so mobile runs only the locale-blind case tokens.
 */
const PHYSICAL_DIRECTION_OPTIONS = {
  web: { direction: true, textCase: false },
  mobile: { direction: false, textCase: true },
};

/**
 * Base JavaScript configuration for config files and scripts.
 * Includes: JS recommendations + import ordering + the i18n restricted syntax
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

    // Formatting boundary (portfolio/rules/i18n.md §4)
    'no-restricted-syntax': ['error', ...i18nRestrictedSyntax],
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

    // Formatting boundary (portfolio/rules/i18n.md §4)
    'no-restricted-syntax': ['error', ...i18nRestrictedSyntax],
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
 * Pass the project's own `@galanov-and-co/eslint-rules` plugin object as
 * `options.plugin` to register it as `local` and turn on
 * `local/no-physical-direction-class` for `options.platform` (`'web'`, the default,
 * for frontend and Worker code; `'mobile'` for React Native). The plugin is a
 * parameter, never a dependency of this package: a second, separately resolved copy
 * registered under `local` fails with "Cannot redefine plugin". Without it, no
 * `local/*` rule is on.
 *
 * @param {Object} globalsToMerge - Runtime-specific globals (e.g., globals.browser, globals.serviceworker)
 * @param {string} tsconfigRootDir - Root directory for tsconfig (use import.meta.dirname)
 * @param {Object} additionalRules - Optional rule overrides (applied last)
 * @param {{ plugin?: Object, platform?: 'web' | 'mobile' }} options - The local plugin and the platform
 * @returns {Object} Complete TypeScript config object
 */
export function createTsConfig(globalsToMerge, tsconfigRootDir, additionalRules = {}, options = {}) {
  const { plugin, platform = 'web' } = options;
  if (!Object.hasOwn(PHYSICAL_DIRECTION_OPTIONS, platform)) {
    throw new TypeError(
      `createTsConfig: unknown platform ${JSON.stringify(platform)}; expected 'web' or 'mobile'`,
    );
  }
  const config = {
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
  if (plugin === undefined) {
    return config;
  }
  return {
    ...config,
    plugins: {
      ...baseTsConfig.plugins,
      local: plugin,
    },
    rules: {
      ...baseTsConfig.rules,
      'local/no-physical-direction-class': ['error', PHYSICAL_DIRECTION_OPTIONS[platform]],
      ...additionalRules,
    },
  };
}

/**
 * Helper to create test file config with custom plugin.
 *
 * `local/no-physical-direction-class` is off here: a test asserts on class strings
 * it does not ship. Set explicitly, so a source block that turns it on for the same
 * files does not leak into tests.
 *
 * @param {Object} localPlugin - Custom ESLint plugin (e.g., @galanov-and-co/eslint-rules)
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
      'local/no-physical-direction-class': 'off',
      ...additionalRules,
      'local/test-filename-pattern': 'error',
    },
  };
}
