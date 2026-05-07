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
    },
  },
};
