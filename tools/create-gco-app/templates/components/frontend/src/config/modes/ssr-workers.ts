// NOTE: @astrojs/cloudflare is not installed by default (static mode).
// Run `pnpm mode:ssr` to install it and switch to SSR Workers mode.

// @ts-expect-error — @astrojs/cloudflare is only installed in SSR mode (run `pnpm mode:ssr`)
import cloudflare from '@astrojs/cloudflare';

import type { ModeConfig } from './types.ts';

/**
 * SSR Workers mode fragment — Cloudflare Workers deployment target.
 * Uses the Cloudflare adapter and server output to enable server-side rendering.
 *
 * NOTE: This mode requires `@astrojs/cloudflare` and `workers-og` to be installed.
 * Run `pnpm mode:ssr` to switch to this mode (installs required dependencies).
 */
export const modeConfig: ModeConfig = {
  astro: {
    // eslint-disable-next-line @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-assignment
    adapter: cloudflare({ imageService: 'compile' }),
    output: 'server',
  },
  vite: {
    ssr: {
      // Bundle workers-og for SSR instead of treating it as external.
      // Its WASM imports (yoga, resvg) use static ESM `import` syntax designed
      // for the Cloudflare Workers runtime and cannot be resolved by Node.js.
      noExternal: ['workers-og'],
      // Pre-bundle, for the workerd SSR environment, packages vite would
      // otherwise discover mid-request. A mid-request discovery re-optimizes
      // and reloads the workerd program, and the request in flight answers 200
      // with an empty body.
      //
      // - `@inlang/paraglide-js/urlpattern-polyfill`: imported by the runtime
      //   the paraglide vite plugin writes into `src/paraglide/` at dev start
      //   (custom `urlPatterns` make it import the polyfill). Without it, the
      //   first `astro dev` after `pnpm mode:ssr` answered its first page empty
      //   (gco-devkit#552, Astro 7.3.5).
      // - `astro-seo`: imported only from .astro frontmatter, which the
      //   dependency scanner skips. Its mid-request discovery was measured in
      //   gco-iam 7d99a47 (gco-iam#59, Astro 7.1.6) with this block and the
      //   client `optimizeDeps.include` both removed. gco-devkit#552 removed
      //   this entry alone, kept the client block, and saw no discovery on
      //   7.3.5; that does not show the entry is unneeded.
      //
      // This include belongs to this mode only. In static mode Node runs SSR
      // and externalizes `astro-seo`, so nothing is re-optimized. From Astro
      // 7.3.3, which creates the dev request handler at server start,
      // `ssr.optimizeDeps.include` naming a resolvable package alongside
      // `@astrojs/svelte` makes `astro dev` answer every page with 500
      // "Unexpectedly unable to find a component instance for route".
      // SSR Workers mode serves 200 with it.
      optimizeDeps: {
        include: ['astro-seo', '@inlang/paraglide-js/urlpattern-polyfill'],
      },
    },
  },
};
