/// <reference types="astro/client" />

declare module '@tailwindcss/vite';

/**
 * `cloudflare:workers`, a workerd built-in. SSR mode's server `t` (`src/i18n/server-t/ssr-workers.ts`) imports its
 * `env`. No types package for it is in the program in either mode, and both modes type-check that file, so its shape
 * is declared here: the `ASSETS` binding the server reads catalogs through. Vitest resolves the specifier to
 * `tests/helpers/cloudflare-workers-stub.ts`, which has the same shape.
 */
declare module 'cloudflare:workers' {
  import type { AssetsEnv } from '@galanov-and-co/i18n/workers';

  export const env: AssetsEnv;
}
