import { cloudflareTest } from '@cloudflare/vitest-pool-workers';
import { NoUnexpectedSkips } from '@galanov-and-co/vitest-no-skips';
import { defineConfig } from 'vitest/config';

/** The tests that run inside workerd (vitest-pool-workers), beside a Worker with a real `ASSETS` binding. */
export default defineConfig({
  plugins: [cloudflareTest({ wrangler: { configPath: './test/workers/wrangler.jsonc' } })],
  test: {
    include: ['test/**/*.workers.test.ts'],
    reporters: ['default', new NoUnexpectedSkips()],
  },
});
