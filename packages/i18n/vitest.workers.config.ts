import { cloudflareTest } from '@cloudflare/vitest-pool-workers';
import { NoUnexpectedSkips } from '@galanov-and-co/vitest-no-skips';
import { defineConfig } from 'vitest/config';

import { correctnessPlan } from './test/correctness/plan.ts';

/**
 * The tests that run inside workerd (vitest-pool-workers), beside a Worker with a real `ASSETS` binding. The
 * correctness suite's plan is built here, in Node, from the registry's workerd column, and handed to the tests.
 */
export default defineConfig({
  plugins: [cloudflareTest({ wrangler: { configPath: './test/workers/wrangler.jsonc' } })],
  test: {
    include: ['test/**/*.workers.test.ts'],
    provide: { correctness: correctnessPlan('workerd') },
    reporters: ['default', new NoUnexpectedSkips()],
  },
});
