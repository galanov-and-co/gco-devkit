import { cloudflareTest } from '@cloudflare/vitest-pool-workers';
import { NoUnexpectedSkips } from '@galanov-and-co/vitest-no-skips';
import { defineConfig } from 'vitest/config';

import { HOST_DECOYS } from './tests/workers/decoys.js';
import { falScript } from './tests/workers/durable/fal-script.js';
import { STALL_CASE } from './tests/workers/durable/script.js';
import { replayOutbound } from './tests/workers/outbound.js';
import { workerAlias } from './vitest.core.js';

// The tests that run inside `workerd` (vitest-pool-workers): the core's edge build and this package's, as a Worker
// loads the two: by their names, which resolve to each one's edge sources (`workerAlias`). Every request a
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
const DURABLE = 'tests/workers/durable/**/*.workers.test.ts';

// Three Workers: the tests' own; one with `no_global_navigator`, under which the edge environment must still tell
// how the runtime reads a path (tests/workers/no-navigator); and one with a Durable Object at nightale's date, whose
// requests go to a scripted fal (tests/workers/durable). That one's wait lasts past three minutes on purpose, and
// `pnpm test` runs it with the rest: the projects run at once, so it sets the run's length to about 3.5 minutes.
export default defineConfig({
  test: {
    passWithNoTests: false,
    reporters: ['default', new NoUnexpectedSkips()],
    // At nightale's date, 2026-02-24, `workerd` rejects a promise of its own, unhandled, with the reason a fetch
    // whose body is being read is aborted by. The stall case of tests/workers/durable/fal.workers.test.ts aborts one
    // on purpose, with the adapter's `NoReply`, an error with no message: that rejection, from that case alone, is
    // let pass. Every other unhandled error still fails the run.
    onUnhandledError: (error) => {
      const from = error as Error & { VITEST_TEST_NAME?: string; VITEST_TEST_PATH?: string };
      return !(
        from.VITEST_TEST_NAME === STALL_CASE &&
        from.VITEST_TEST_PATH?.endsWith('/tests/workers/durable/fal.workers.test.ts') === true &&
        from.message === ''
      );
    },
    projects: [
      {
        resolve: { alias: workerAlias },
        plugins: [
          cloudflareTest({ wrangler: { configPath: './tests/workers/wrangler.jsonc' }, miniflare }),
        ],
        test: {
          name: 'workerd',
          include: ['tests/workers/**/*.workers.test.ts'],
          exclude: [NO_NAVIGATOR, DURABLE],
          testTimeout,
        },
      },
      {
        resolve: { alias: workerAlias },
        plugins: [
          cloudflareTest({
            wrangler: { configPath: './tests/workers/no-navigator/wrangler.jsonc' },
            miniflare,
          }),
        ],
        test: { name: 'workerd without navigator', include: [NO_NAVIGATOR], testTimeout },
      },
      {
        resolve: { alias: workerAlias },
        plugins: [
          cloudflareTest({
            wrangler: { configPath: './tests/workers/durable/wrangler.jsonc' },
            miniflare: { outboundService: falScript() },
          }),
        ],
        // The wait takes about 185 s; ten minutes bounds it on a loaded machine.
        test: { name: 'workerd durable object', include: [DURABLE], testTimeout: 600_000 },
      },
    ],
  },
});
