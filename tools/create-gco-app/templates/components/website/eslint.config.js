import * as sharedConfig from '@galanov-and-co/config-eslint';
import {
  baseJsConfig,
  createTsConfig,
  createTestConfig,
  prettierConfig,
} from '@galanov-and-co/config-eslint';
import { createWebsiteUiConfig } from '@galanov-and-co/config-eslint/ui';
import rules from '@galanov-and-co/eslint-rules';
import { defineConfig } from 'eslint/config';
import globals from 'globals';
import { readFileSync } from 'node:fs';

// The fourth argument turns on `local/no-physical-direction-class` for web class strings.
const websiteTsConfig = createTsConfig(
  globals.browser,
  import.meta.dirname,
  {},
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
      '.visual',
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
  // Module boundary enforcement (modulith architecture)
  // ============================================================================
  {
    // `.svelte` is included alongside `.astro`: the shared `local/module-boundary`
    // rule is a parser-agnostic ESTree visitor (ImportDeclaration / Export*), so
    // the `svelte-eslint-parser` set on `.svelte` files below feeds it standard
    // import nodes -- no shared-package change is required.
    files: ['src/**/*.{ts,astro,svelte}'],
    plugins: { local: rules },
    rules: {
      // allowedInfraModules: [] -- add infrastructure modules here
      // Example: allowedInfraModules: ['auth'] for a cross-cutting auth module
      'local/module-boundary': ['error', { allowedInfraModules: [], directComponents: true }],
      // User-facing copy belongs in the message catalog. The rule deliberately
      // leaves dynamic expressions alone: only literal Astro/Svelte forms
      // are statically knowable (portfolio/rules/i18n.md §2).
      'local/no-hardcoded-user-string': 'error',
    },
  },

  // ============================================================================
  // JavaScript (config files, scripts)
  // ============================================================================
  baseJsConfig,

  // ============================================================================
  // TypeScript (type-aware, browser globals)
  // ============================================================================
  websiteTsConfig,

  // ============================================================================
  // Pages: only components of the UI library, described exceptions, accessible markup
  // ============================================================================
  ...createWebsiteUiConfig({
    uiLibrary: '@packages/ui-library',
    // For the head and the language, not for the look of a page.
    nonUiPackages: ['@galanov-and-co/i18n', 'astro-seo'],
  }),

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
