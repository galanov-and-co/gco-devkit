// noinspection ES6PreferShortImport

import { defineConfig } from 'vitest/config';

import {
  scanArchitecturalImports,
  scanModuleImports,
  scanSqlStrings,
} from './tests/helpers/architecture';
import { createWorkersTestConfig } from './tests/helpers/vitest-helpers';
import { createWorkersRuntimeConfig } from './tests/helpers/vitest-runtime-helpers';

const runtimeConfig = await createWorkersRuntimeConfig({ projectRoot: import.meta.dirname });

// noinspection JSUnusedGlobalSymbols
export default defineConfig({
  ...runtimeConfig,
  ...createWorkersTestConfig({
    include: ['**/*.unit.test.ts'],
    reportsDirectory: './.unit-tests',
    coverageThresholds: { branches: 90, functions: 90, lines: 90, statements: 90 },
    // index.ts is a thin composition root (wiring only). Its behaviors (basePath,
    // env validation caching) are tested via lightweight Hono instances that avoid
    // re-importing the full module graph on every test — see index.unit.test.ts.
    coverageExclude: ['src/index.ts', 'src/generated/**'],
  }),
  define: {
    __ARCH_IMPORTS__: JSON.stringify(scanArchitecturalImports()),
    __MODULE_IMPORTS__: JSON.stringify(scanModuleImports()),
    __SQL_STRINGS__: JSON.stringify(scanSqlStrings()),
  },
});
