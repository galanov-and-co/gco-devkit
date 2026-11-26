import { defineConfig } from 'vitest/config';

// The built-output tests: they read the pages `pnpm build` writes (`quality:local` orders it first). In SSR mode
// (`output: 'server'`) the build writes no page, so the global setup first fetches each one from the built Worker
// under `wrangler dev` (`scripts/served-pages.ts`), and the tests read those.

// noinspection JSUnusedGlobalSymbols
export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/build/**/*.build.test.ts'],
    globalSetup: ['tests/build/served-pages.global-setup.ts'],
    // A test here parses every built page: a page per shipped language and route, some hundreds at tier 3. The
    // default 5 s is a unit test's budget, and a loaded host spent 7 s parsing 156 pages once.
    testTimeout: 60_000,
  },
});
