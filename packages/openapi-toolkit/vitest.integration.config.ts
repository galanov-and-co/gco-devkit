import { defineConfig } from 'vitest/config';

// Every file here spawns a real binary — `openapi-build` (redocly lint → clean →
// bundle), `tsc`, `tsx`+orval — each with its own 60000 ms `spawnSync` timeout,
// so the vitest budget around them has to be at least as large or the inner
// timeout can never fire. `hookTimeout` covers the one that lives in a hook:
// `client-codegen.integration.test.ts`'s `beforeAll` runs the orval generation
// through `tsx` (also `timeout: 60000`), which vitest's 10 s hook default would
// cut short. `fileParallelism: false` keeps those builds from contending.
//
// `vitest.config.ts` extends this file as its `integration` project, so the bare
// `vitest run` CI executes gets these same budgets (gco-devkit#590).
export default defineConfig({
  test: {
    include: ['**/*.integration.test.ts'],
    testTimeout: 60_000,
    hookTimeout: 60_000,
    fileParallelism: false,
  },
});
