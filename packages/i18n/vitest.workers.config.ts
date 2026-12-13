import { cloudflareTest } from '@cloudflare/vitest-plugin';
import { NoUnexpectedSkips } from '@galanov-and-co/vitest-no-skips';
import { defineConfig } from 'vitest/config';

import { correctnessPlan } from './test/correctness/plan.ts';
import { writeWorkerAssets } from './test/workers/assets.ts';

/**
 * The tests that run inside workerd (@cloudflare/vitest-plugin), beside a Worker with a real `ASSETS` binding over the
 * files `writeWorkerAssets` writes first. The correctness suite's plan is built here, in Node, from the registry's
 * workerd column, and handed to the tests.
 */
const assets = writeWorkerAssets();

export default defineConfig({
  plugins: [cloudflareTest({ wrangler: { configPath: './test/workers/wrangler.jsonc' } })],
  test: {
    include: ['test/**/*.workers.test.ts'],
    provide: { correctness: correctnessPlan('workerd'), assets },
    reporters: ['default', new NoUnexpectedSkips()],
  },
});
