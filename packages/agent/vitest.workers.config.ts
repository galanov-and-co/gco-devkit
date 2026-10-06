import { cloudflareTest } from '@cloudflare/vitest-pool-workers';
import { NoUnexpectedSkips } from '@galanov-and-co/vitest-no-skips';
import { defineConfig } from 'vitest/config';

import { replayOutbound } from './tests/workers/outbound.js';

// The tests that run inside `workerd` (vitest-pool-workers): the edge build as a Worker loads it. Every request a
// test sends leaves through the outbound service, here in Node, which replays a recording and logs what arrived
// (tests/workers/outbound.ts). No `coverage` block: the thresholds are `vitest.config.ts`'s, measured on Node.
export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: './tests/workers/wrangler.jsonc' },
      miniflare: { outboundService: replayOutbound() },
    }),
  ],
  test: {
    include: ['tests/workers/**/*.workers.test.ts'],
    passWithNoTests: false,
    reporters: ['default', new NoUnexpectedSkips()],
  },
});
