import { getViteConfig } from 'astro/config';

// The built-output tests: they read the pages `pnpm build` writes (`quality:local` orders it first). In SSR mode
// (`output: 'server'`) the build writes no page, so the global setup first fetches each one from the built Worker
// under `astro preview` (`scripts/served-pages.ts`), and the tests read those.
//
// `getViteConfig` compiles `.astro` files, for the picker check that renders the picker alone in a language SSR mode
// serves no page in. It reads no `astro.config.ts` (`configFile: false`): the Cloudflare adapter there would run the
// tests inside workerd. The component needs only the config's `@` alias.

// noinspection JSUnusedGlobalSymbols
export default getViteConfig(
  {
    resolve: { alias: { '@': `${import.meta.dirname}/src` } },
    test: {
      environment: 'node',
      include: ['tests/build/**/*.build.test.ts'],
      globalSetup: ['tests/build/served-pages.global-setup.ts'],
      // A test here parses every built page: a page per shipped language and route, some hundreds at tier 3. The
      // default 5 s is a unit test's budget, and a loaded host spent 7 s parsing 156 pages once.
      testTimeout: 60_000,
    },
  },
  { configFile: false },
);
