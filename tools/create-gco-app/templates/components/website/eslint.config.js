import eslintComments from '@eslint-community/eslint-plugin-eslint-comments';
import * as sharedConfig from '@galanov-and-co/config-eslint';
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
import svelte from 'eslint-plugin-svelte';
import globals from 'globals';
import { readFileSync } from 'node:fs';
import svelteParser from 'svelte-eslint-parser';
import tseslint from 'typescript-eslint';

// The fourth argument turns on `local/no-physical-direction-class` for web class strings.
const websiteTsConfig = createTsConfig(
  globals.browser,
  import.meta.dirname,
  {
    // Website-specific override for React attributes
    '@typescript-eslint/no-misused-promises': [
      'error',
      { checksVoidReturn: { attributes: false } },
    ],
  },
  { plugin: rules, platform: 'web' },
);

// SSR mode's config fragment imports `@astrojs/cloudflare`, which only `pnpm mode:ssr` installs. tsconfig.json
// excludes it from `include`, so it is in the TypeScript program only when `src/config/frontend-mode.ts` re-exports
// it, in SSR mode. A typed lint of a file outside the program fails, so static mode ignores it. The mode is read as
// `.lighthouserc.cjs` reads it: any line that does not re-export the SSR fragment counts as static here.
const SSR_FRAGMENT = 'src/config/modes/ssr-workers.ts';
const ssr = readFileSync(
  new URL('./src/config/frontend-mode.ts', import.meta.url),
  'utf8',
).includes('./modes/ssr-workers.ts');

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
      '.wrangler',
      // An SSR build's Build Output and generated types.
      '.cloudflare',
      // The mode templates `pnpm mode:*` renders: `cloudflare.config.ts` imports `cf/config`, which static mode
      // does not install. The file the switch writes from it is linted at the website root.
      'src/config/templates',
      'src/generated/**/*',
      // What `gco-i18n sync` builds: the format-data modules, regenerated on every sync.
      'src/i18n/intl',
      // What `gco-i18n sync` writes where the catalog holds the language picker's keys: generated and
      // committed, so `gco-i18n check` refuses any edit to it, a lint fix's included.
      'src/i18n/picker-table.ts',
      ...(ssr ? [] : [SSR_FRAGMENT]),
    ],
  },

  // ============================================================================
  // Disable directives
  // ============================================================================
  {
    // A directive that silences nothing is an error in its own right, not a warning that
    // `--max-warnings 0` happens to catch. Every disable says why after ` -- `, so an exception to
    // `local/no-hardcoded-user-string` reaches review with its reason (portfolio/rules/i18n.md §2).
    linterOptions: { reportUnusedDisableDirectives: 'error' },
    plugins: { '@eslint-community/eslint-comments': eslintComments },
    rules: {
      '@eslint-community/eslint-comments/require-description': [
        'error',
        { ignore: ['eslint-enable'] },
      ],
    },
  },

  // ============================================================================
  // Module boundary enforcement (modulith architecture)
  // ============================================================================
  {
    // `.svelte` is included alongside `.astro`: the shared `local/module-boundary`
    // rule is a parser-agnostic ESTree visitor (ImportDeclaration / Export*), so
    // the `svelte-eslint-parser` set on `.svelte` files below feeds it standard
    // import nodes -- no shared-package change is required.
    files: ['src/**/*.{ts,tsx,jsx,astro,svelte}'],
    plugins: { local: rules },
    rules: {
      // allowedInfraModules: [] -- add infrastructure modules here
      // Example: allowedInfraModules: ['auth'] for a cross-cutting auth module
      'local/module-boundary': ['error', { allowedInfraModules: [] }],
      // User-facing copy belongs in the message catalog. The rule deliberately
      // leaves dynamic expressions alone: only literal JSX/Astro/Svelte forms
      // are statically knowable (portfolio/rules/i18n.md §2).
      'local/no-hardcoded-user-string': 'error',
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
    ...websiteTsConfig,
    languageOptions: {
      ...websiteTsConfig.languageOptions,
      parserOptions: {
        ...websiteTsConfig.languageOptions.parserOptions,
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
    // The shared TypeScript block's `**/*.ts` already matches these virtual files and registers the plugin; a
    // second `recommendedTypeChecked` here redefines it ("Cannot redefine plugin") once the shared config
    // resolves its own `typescript-eslint`.
    files: ['**/*.astro/*.ts'],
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
  // Svelte islands (recommended rules + compiler a11y promoted to errors)
  // ============================================================================
  ...svelte.configs.recommended,
  {
    files: ['**/*.svelte', '**/*.svelte.ts', '**/*.svelte.js'],
    languageOptions: {
      // svelte-eslint-parser owns the `.svelte` file; delegate `<script lang="ts">`
      // to the TS parser and register `.svelte` as a TS-recognized extension so
      // type-aware tooling resolves island imports (@/modules, @/generated, ...).
      parser: svelteParser,
      parserOptions: {
        parser: tseslint.parser,
        extraFileExtensions: ['.svelte'],
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
      globals: { ...globals.browser },
    },
    rules: {
      // Promote the Svelte compiler's `a11y_*` warnings to gating lint errors.
      // eslint-plugin-svelte ships no a11y rule category -- in Svelte, a11y is the
      // compiler's job, and `svelte/valid-compile` surfaces those warnings here.
      // This is the Svelte analog of the `jsx-a11y` block above. Coverage is
      // static-only (dynamic attribute expressions are skipped); axe-core in the
      // Playwright E2E layer remains the runtime a11y net.
      'svelte/valid-compile': 'error',
    },
  },

  // ============================================================================
  // i18n restricted syntax in components (portfolio/rules/i18n.md §4)
  // ============================================================================
  {
    // The shared TypeScript block covers `.ts` and `.tsx` only, so a component
    // could still build an `Intl` object inline. This adds the same entries to
    // `.astro` frontmatter and `.svelte` scripts and markup, through the parsers
    // set above. `i18nRestrictedSyntax` ships in config-eslint 4; under 3 it is
    // absent and this block adds no entries, so read it from the namespace.
    files: ['src/**/*.{astro,svelte}'],
    rules: { 'no-restricted-syntax': ['error', ...(sharedConfig.i18nRestrictedSyntax ?? [])] },
  },

  // ============================================================================
  // Test Files (test filename pattern enforcement)
  // ============================================================================
  {
    ...createTestConfig(rules, globals.browser, import.meta.dirname),
    files: ['**/*.{test,spec}.{ts,js}'],
  },
  {
    // `.build.test.ts`: the tests that read the built output (`vitest.build.config.ts`).
    files: ['**/*.{test,spec}.{ts,js}'],
    rules: {
      'local/test-filename-pattern': [
        'error',
        { pattern: '^.+\\.(unit|integration|build|e2e|vrt)\\.test\\.(ts|js)$' },
      ],
    },
  },

  // Prettier last to disable conflicting rules
  prettierConfig,
]);
