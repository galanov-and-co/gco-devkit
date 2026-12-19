import cloudflare from '@astrojs/cloudflare';
import { bundleInputsPlugin } from '@galanov-and-co/i18n/build';

import type { ModeConfig } from './types.ts';

/**
 * SSR Workers mode fragment — Cloudflare Workers deployment target.
 * Uses the Cloudflare adapter and server output to enable server-side rendering.
 *
 * Run `pnpm mode:ssr` to switch to this mode, which installs `@astrojs/cloudflare`. Static mode does not install it.
 * `tsconfig.json` excludes this file from `include`, so it is type-checked and linted only when
 * `src/config/frontend-mode.ts` re-exports it, in SSR mode. In a static website an IDE that opens this file shows
 * TS2307 for the adapter import; that is expected.
 *
 * The Open Graph image is prerendered: `prerenderEnvironment: 'node'` renders
 * prerendered routes in Node at build, where `src/og/endpoints/static.ts` runs
 * satori and the native resvg as in static mode, and the Worker serves the PNG
 * as a static asset. The Worker cannot render it itself: satori's font engine
 * fails in workerd (vercel/satori#878), and `workers-og`, which renders there,
 * bundles a satori older than its security fix (gco-devkit#1858).
 *
 * `session: false`: the adapter otherwise turns on Astro sessions backed by a KV namespace binding named `SESSION`,
 * which the Cloudflare Vite plugin would provision on deploy. The website keeps no session; a website that needs one
 * declares its KV namespace in `cloudflare.config.ts` and removes this line.
 */
export const modeConfig: ModeConfig = {
  astro: {
    adapter: cloudflare({ imageService: 'compile', prerenderEnvironment: 'node' }),
    output: 'server',
    session: false,
  },
  vite: {
    // The server script's inputs, recorded for the gate `pnpm build` runs
    // after the build in this mode (`scripts/bundle-input-gate.ts`): an Astro
    // server build writes no metafile for `gco-i18n bundle-inputs` to read.
    plugins: [bundleInputsPlugin({ outFile: '.astro/bundle-inputs.json' })],
    ssr: {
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
      // Measured under Astro 7.3.6 (published 2026-10-06), when only static
      // mode installed the packages of `src/og/endpoints/static.ts`: the scan
      // reached that file, failed on them and pre-bundled nothing it found. On a cold
      // cache the first request then discovered `@galanov-and-co/i18n/routing`,
      // `@galanov-and-co/i18n` with `/registry`, and `/workers`, one reload
      // each; where the package is linked from a checkout and not installed,
      // it discovered the four `@formatjs/intl-*` packages `/workers` imports
      // instead. With these entries neither start reloads: `/workers` is
      // pre-bundled with what it imports.
      //
      // `@resvg/resvg-js` is excluded: it is a native Node binding, which the
      // OG endpoint loads only in Node, at build. Pre-bundled for workerd, it
      // failed with UNLOADABLE_DEPENDENCY on the `.node` file, and `astro dev`
      // answered 500 for an OG path no image is rendered at, where 404 is due.
      //
      // The server imports `catalogFor` from `src/i18n/catalog.ts`, which
      // `gco-i18n sync` writes to re-export it from `/workers`. `/routing`
      // also decides the server's suggestion line (`offerTag`, called from
      // `src/i18n/offer.ts`).
      optimizeDeps: {
        include: [
          'astro-seo',
          '@galanov-and-co/i18n',
          '@galanov-and-co/i18n/registry',
          '@galanov-and-co/i18n/routing',
          '@galanov-and-co/i18n/workers',
        ],
        exclude: ['@resvg/resvg-js'],
      },
    },
  },
};
