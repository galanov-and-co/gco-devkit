import {
  baseJsConfig,
  createTestConfig,
  createTsConfig,
  i18nRestrictedSyntax,
  prettierConfig,
} from '@galanov-and-co/config-eslint';
import local from '@galanov-and-co/eslint-rules';
import { defineConfig } from 'eslint/config';
import globals from 'globals';

const unitTests = ['src/**/*.test.ts'];

// Typed through `test/tsconfig.json`: the suites, their helpers and the scripts.
const testProject = {
  parserOptions: {
    project: ['./test/tsconfig.json'],
    tsconfigRootDir: import.meta.dirname,
  },
};

export default defineConfig([
  {
    // `vendor/` is a third-party build (see vendor/icu-minify/SOURCE). The boundary fixtures break the import
    // rules on purpose and sit outside every tsconfig.
    ignores: ['node_modules', 'dist', 'coverage', 'vendor', 'test/fixtures'],
  },

  // This config file and any other JavaScript
  baseJsConfig,

  // ============================================================================
  // Package source
  // ============================================================================
  {
    ...createTsConfig(globals.node, import.meta.dirname),
    files: ['src/**/*.ts'],
    ignores: unitTests,
  },

  // ============================================================================
  // Scripts
  // ============================================================================
  {
    ...createTsConfig(globals.node, import.meta.dirname),
    files: ['scripts/**/*.ts'],
    languageOptions: { globals: globals.node, ...testProject },
  },

  // ============================================================================
  // Tests and the vitest configs
  // ============================================================================
  // The unit tests sit in `src/` and are typed by `tsconfig.json`. `test/` sits outside its `src/**/*` include, so
  // it is typed against `test/tsconfig.json` via the classic `project` option. The vitest configs get a project of
  // their own, `tsconfig.vitest.json`: vitest's types reach `@types/jsdom`, which loads the DOM lib, and its
  // `WebSocket` would replace Node's in the probe scripts that `test/tsconfig.json` also types.
  {
    ...createTestConfig(local, globals.node, import.meta.dirname),
    files: unitTests,
  },
  {
    ...createTestConfig(local, globals.node, import.meta.dirname),
    files: ['test/**/*.ts'],
    languageOptions: { globals: globals.node, ...testProject },
  },
  {
    ...createTestConfig(local, globals.node, import.meta.dirname),
    files: ['vitest.*.ts'],
    languageOptions: {
      globals: globals.node,
      parserOptions: {
        project: ['./tsconfig.vitest.json'],
        tsconfigRootDir: import.meta.dirname,
      },
    },
  },

  // The suites' tiers: `*.engines.test.ts` runs against each JavaScript engine (vitest.engines.config.ts), and
  // `*.workers.test.ts` inside workerd (vitest.workers.config.ts). The shared pattern knows unit, integration,
  // e2e and vrt only, and `createTestConfig` sets it after its own `additionalRules`, so the package's pattern
  // is a later block (as in packages/agent).
  {
    files: [...unitTests, 'test/**/*.ts'],
    rules: {
      'local/test-filename-pattern': [
        'error',
        { pattern: '^.+\\.(unit|integration|engines|workers)\\.test\\.ts$' },
      ],
    },
  },

  // This package is the `Intl` boundary that portfolio/rules/i18n.md §4 sends every other package through, so
  // it constructs `Intl` objects by design. Only the inline-constructor entries are dropped; the
  // `localeCompare` and digit-strip entries still apply.
  {
    files: ['**/*.ts'],
    rules: {
      'no-restricted-syntax': [
        'error',
        ...i18nRestrictedSyntax.filter(({ selector }) => !selector.includes("name='Intl'")),
      ],
    },
  },

  // `probeIntl` is sent into every engine as source text (`probeIntl.toString()`, scripts/probe/engines.ts), Hermes
  // among them, so its body keeps ES5 syntax: `var`, and a binding on every `catch`.
  {
    files: ['scripts/probe/probe-intl.ts'],
    rules: {
      'no-var': 'off',
      '@typescript-eslint/no-unused-vars': ['error', { caughtErrors: 'none' }],
    },
  },

  // scripts/registry-build.ts writes these with a `/* eslint-disable */` header; the header is part of the
  // generated text that `registry:check` compares, so an unused-directive report must not ask to remove it.
  {
    files: ['src/registry/*.generated.ts'],
    linterOptions: { reportUnusedDisableDirectives: 'off' },
  },

  // Prettier last to disable conflicting rules
  prettierConfig,
]);
