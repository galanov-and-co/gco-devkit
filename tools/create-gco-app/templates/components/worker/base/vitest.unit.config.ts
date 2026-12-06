// noinspection ES6PreferShortImport

import { defineConfig } from 'vitest/config';

import {
  scanAliasImports,
  scanArchitecturalImports,
  scanModuleImports,
  scanSqlStrings,
} from './tests/helpers/architecture.ts';
import { productMessageKeys } from './tests/helpers/product-catalog.ts';
import { createWorkersTestConfig } from './tests/helpers/vitest-helpers.ts';
import { createWorkersRuntimeConfig } from './tests/helpers/vitest-runtime-helpers.ts';

const runtimeConfig = await createWorkersRuntimeConfig({ projectRoot: import.meta.dirname });

// noinspection JSUnusedGlobalSymbols
export default defineConfig({
  ...runtimeConfig,
  ...createWorkersTestConfig({
    include: ['**/*.unit.test.ts'],
    reportsDirectory: './.unit-tests',
    coverageThresholds: { branches: 90, functions: 90, lines: 90, statements: 90 },
    // src/index.ts is the composition root (portfolio/rules/edge/workers.md §4): it
    // applies the env check (once per app), the error handlers and the routes. Their logic
    // lives in src/env.ts, src/middleware/error-handler.ts and src/greeting/, all measured
    // here; /health's constant reply stays inline. src/env.schema.ts
    // is config-only (zod schema + TS types, no runtime branches); src/generated/**
    // is machine-generated output. src/env.ts (where `validateEnv` lives) is
    // INCLUDED in coverage — its branches are exercised by env.unit.test.ts.
    coverageExclude: ['src/index.ts', 'src/env.schema.ts', 'src/generated/**'],
  }),
  define: {
    __ARCH_IMPORTS__: JSON.stringify(scanArchitecturalImports()),
    __MODULE_IMPORTS__: JSON.stringify(scanModuleImports()),
    __ALIAS_IMPORTS__: JSON.stringify(scanAliasImports()),
    __SQL_STRINGS__: JSON.stringify(scanSqlStrings()),
    __PRODUCT_MESSAGE_KEYS__: JSON.stringify(productMessageKeys(import.meta.dirname)),
  },
});
