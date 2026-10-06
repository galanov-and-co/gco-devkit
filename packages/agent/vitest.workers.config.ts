import { cloudflareTest } from '@cloudflare/vitest-pool-workers';
import { NoUnexpectedSkips } from '@galanov-and-co/vitest-no-skips';
import { defineConfig } from 'vitest/config';

import { HOST_DECOYS } from './tests/workers/decoys.js';
import { replayOutbound } from './tests/workers/outbound.js';

// The tests that run inside `workerd` (vitest-pool-workers): the edge build as a Worker loads it. Every request a
// test sends leaves through the outbound service, here in Node, which replays a recording and logs what arrived
// (tests/workers/outbound.ts). No `coverage` block: the thresholds are `vitest.config.ts`'s, measured on Node.
const miniflare = {
  outboundService: replayOutbound(),
  // The decoys are bindings, so the Worker's `process.env` holds them (tests/workers/decoys.ts).
  bindings: {
    ...HOST_DECOYS,
    // Asks tests/workers/runtime-names.workers.test.ts to print its record anew.
    ...(process.env['AGENT_RUNTIME_NAMES_PRINT'] === '1' ? { AGENT_RUNTIME_NAMES_PRINT: '1' } : {}),
  },
};
// The replayed run takes about three seconds alone and went past the five-second default on a loaded machine; once
// timed out it keeps sending, and its request lands in the next case's log.
const testTimeout = 60_000;
const NO_NAVIGATOR = 'tests/workers/no-navigator/**/*.workers.test.ts';

// Two Workers: the tests' own, and one with `no_global_navigator`, under which the edge environment must still tell
// how the runtime reads a path (tests/workers/no-navigator).
export default defineConfig({
  test: {
    passWithNoTests: false,
    reporters: ['default', new NoUnexpectedSkips()],
    projects: [
      {
        plugins: [
          cloudflareTest({ wrangler: { configPath: './tests/workers/wrangler.jsonc' }, miniflare }),
        ],
        test: {
          name: 'workerd',
          include: ['tests/workers/**/*.workers.test.ts'],
          exclude: [NO_NAVIGATOR],
          testTimeout,
        },
      },
      {
        plugins: [
          cloudflareTest({
            wrangler: { configPath: './tests/workers/no-navigator/wrangler.jsonc' },
            miniflare,
          }),
        ],
        test: { name: 'workerd without navigator', include: [NO_NAVIGATOR], testTimeout },
      },
    ],
  },
});
