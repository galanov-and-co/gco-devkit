import { cloudflareTest } from '@cloudflare/vitest-pool-workers';
import { NoUnexpectedSkips } from '@galanov-and-co/vitest-no-skips';
import { defineConfig } from 'vitest/config';

import { HOST_DECOYS } from './tests/workers/decoys.js';
import { replayOutbound } from './tests/workers/outbound.js';

// The tests that run inside `workerd` (vitest-pool-workers): the edge build as a Worker loads it. Every request a
// test sends leaves through the outbound service, here in Node, which replays a recording and logs what arrived
// (tests/workers/outbound.ts). No `coverage` block: the thresholds are `vitest.config.ts`'s, measured on Node.
export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: './tests/workers/wrangler.jsonc' },
      // The decoys are bindings, so the Worker's `process.env` holds them (tests/workers/decoys.ts).
      miniflare: {
        outboundService: replayOutbound(),
        bindings: {
          ...HOST_DECOYS,
          // Asks tests/workers/runtime-names.workers.test.ts to print its record anew.
          ...(process.env['AGENT_RUNTIME_NAMES_PRINT'] === '1'
            ? { AGENT_RUNTIME_NAMES_PRINT: '1' }
            : {}),
        },
      },
    }),
  ],
  test: {
    include: ['tests/workers/**/*.workers.test.ts'],
    passWithNoTests: false,
    // The replayed run takes about three seconds alone and went past the five-second default on a loaded machine;
    // once timed out it keeps sending, and its request lands in the next case's log.
    testTimeout: 60_000,
    reporters: ['default', new NoUnexpectedSkips()],
  },
});
