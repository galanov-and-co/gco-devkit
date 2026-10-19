import { readFileSync } from 'node:fs';
import { defineConfig } from 'vitest/config';

import { FRONTEND_MODE_FILE, parseFrontendMode } from './scripts/frontend-mode.ts';

// The built-output tests: they read the pages `pnpm build` writes (`quality:local` orders it first). In SSR mode
// (`output: 'server'`) the pages carry no `prerender` export and the build writes no HTML, so there is nothing
// for them to read: the run says so and collects none. SSR pages render on request in workerd, which this node run
// does not start, so this suite does not cover them.
const ssr = parseFrontendMode(readFileSync(FRONTEND_MODE_FILE, 'utf8')) === 'ssr';
if (ssr) {
  console.log(
    "test:build: SKIPPED: this frontend is in SSR mode (`output: 'server'`), where `astro build` writes no pages " +
      'to test',
  );
}

// noinspection JSUnusedGlobalSymbols
export default defineConfig({
  test: {
    environment: 'node',
    include: ssr ? [] : ['tests/build/**/*.build.test.ts'],
    passWithNoTests: ssr,
    // A test here parses every built page: a page per shipped language and route, some hundreds at tier 3. The
    // default 5 s is a unit test's budget, and a loaded host spent 7 s parsing 156 pages once.
    testTimeout: 60_000,
  },
});
