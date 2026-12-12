/// <reference types="astro/client" />

declare module '@tailwindcss/vite';

/**
 * A component imported into a `.ts` file, which plain `tsc` cannot read: the picker build test renders
 * `LanguagePicker.astro` through the container API. `astro check` resolves each `.astro` file itself, so a page still
 * gets the component's real `Props`.
 */
declare module '*.astro' {
  import type { AstroComponentFactory } from 'astro/runtime/server/index.js';

  const component: AstroComponentFactory;
  export default component;
}

/**
 * `cloudflare:workers`, a workerd built-in. SSR mode's server `t` (`src/i18n/server-t/ssr-workers.ts`) imports its
 * `env`, and both modes type-check that file. `env` is typed `Cloudflare.Env`, as `@cloudflare/workers-types`
 * declares it, and the `ASSETS` binding the server reads catalogs through is merged into that interface. So the
 * module resolves with no types package in the program, and a project that adds workers-types to its `types` gets
 * one merged `Env`, not two `env` types.
 *
 * With workers-types in the program, its own declaration of the module (`export =`) takes precedence over this one,
 * and the pair type-checks only because the astro preset sets `skipLibCheck: true`. A project whose `wrangler types`
 * output declares `Cloudflare.Env.ASSETS: Fetcher` conflicts with the `ASSETS` merged here.
 *
 * Vitest resolves the specifier to `tests/helpers/cloudflare-workers-stub.ts`, which serves the same `ASSETS` shape.
 */
declare module 'cloudflare:workers' {
  import type { AssetsEnv } from '@galanov-and-co/i18n/workers';

  global {
    namespace Cloudflare {
      interface Env {
        ASSETS: AssetsEnv['ASSETS'];
      }
    }
  }

  export const env: Cloudflare.Env;
}
