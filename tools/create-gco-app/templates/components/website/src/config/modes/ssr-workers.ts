// NOTE: @astrojs/cloudflare is not installed by default (static mode).
// Run `pnpm mode:ssr` to install it and switch to SSR Workers mode.

// @ts-expect-error — @astrojs/cloudflare is only installed in SSR mode (run `pnpm mode:ssr`)
import cloudflare from '@astrojs/cloudflare';
import { bundleInputsPlugin } from '@galanov-and-co/i18n/build';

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
    // eslint-disable-next-line @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-assignment -- the adapter is untyped until `pnpm mode:ssr` installs it
    adapter: cloudflare({ imageService: 'compile' }),
    output: 'server',
  },
  vite: {
    // The server script's inputs, recorded for the gate `pnpm build` runs
    // after the build in this mode (`scripts/bundle-input-gate.ts`): an Astro
    // server build writes no metafile for `gco-i18n bundle-inputs` to read.
    plugins: [bundleInputsPlugin({ outFile: '.astro/bundle-inputs.json' })],
    ssr: {
      // Bundle workers-og for SSR instead of treating it as external.
      // Its WASM imports (yoga, resvg) use static ESM `import` syntax designed
      // for the Cloudflare Workers runtime and cannot be resolved by Node.js.
      noExternal: ['workers-og'],
      // Pre-bundle, for the workerd SSR environment, packages vite would
      // otherwise discover mid-request. A mid-request discovery re-optimizes
      // and reloads the workerd program, and the request in flight answers 200
      // with an empty body. `astro-seo` is imported only from .astro
      // frontmatter, which the dependency scanner skips; its mid-request
      // discovery was measured in gco-iam 7d99a47 (gco-iam#59, Astro 7.1.6).
      //
      // This include belongs to this mode only. In static mode Node runs SSR
      // and externalizes `astro-seo`, so nothing is re-optimized. From Astro
      // 7.3.3, which creates the dev request handler at server start,
      // `ssr.optimizeDeps.include` naming a resolvable package alongside
      // `@astrojs/svelte` makes `astro dev` answer every page with 500
      // "Unexpectedly unable to find a component instance for route".
      // SSR Workers mode serves 200 with it.
      //
      // The `@galanov-and-co/i18n` entry points this website's server
      // code imports are named too, so that they do not depend on the scan.
      // Measured under Astro 7.3.6 (published 2026-10-06): the scan reaches
      // `src/og/endpoints/static.ts`, whose packages only static mode
      // installs, fails on them and pre-bundles nothing it found. On a cold
      // cache the first request then discovered `@galanov-and-co/i18n/routing`,
      // `@galanov-and-co/i18n` with `/registry`, and `/workers`, one reload
      // each; where the package is linked from a checkout and not installed,
      // it discovered the four `@formatjs/intl-*` packages `/workers` imports
      // instead. With these entries neither start reloads: `/workers` is
      // pre-bundled with what it imports. `workers-og`, which the Open Graph
      // endpoint imports, was discovered the same way on the first request
      // for the image.
      //
      // `/workers` and `/workers/lean` are both named: the server imports
      // `catalogFor` from `src/i18n/catalog.ts`, which `gco-i18n sync` writes
      // to name one of the two by the languages this website ships. `/picker`
      // is what the server's suggestion line matches `Accept-Language` with
      // (`src/i18n/offer.ts`).
      optimizeDeps: {
        include: [
          'astro-seo',
          '@galanov-and-co/i18n',
          '@galanov-and-co/i18n/picker',
          '@galanov-and-co/i18n/registry',
          '@galanov-and-co/i18n/routing',
          '@galanov-and-co/i18n/workers',
          '@galanov-and-co/i18n/workers/lean',
          'workers-og',
        ],
      },
    },
  },
};
