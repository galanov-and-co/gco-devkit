import { cloudflareTest } from '@cloudflare/vitest-plugin';
import { NoUnexpectedSkips } from '@galanov-and-co/vitest-no-skips';
import { defineConfig } from 'vitest/config';

/**
 * Every test runs inside workerd beside the fixture worker (test/fixture/), whose one Durable Object class creates a
 * scheduler. Coverage is istanbul's, the provider that instruments code running in workerd.
 */
export default defineConfig({
  plugins: [cloudflareTest({ wrangler: { configPath: './test/fixture/wrangler.toml' } })],
  test: {
    include: ['test/**/*.integration.test.ts'],
    passWithNoTests: false,
    // A batch-shaped test, a hundred tasks scheduled and run through the Durable Object, takes under 100 ms alone
    // but up to 18.2 s on a loaded CI runner, past the 5 s default; the bound is that worst case doubled and rounded
    // up. A test that hangs still fails, at 40 s.
    testTimeout: 40_000,
    reporters: ['default', new NoUnexpectedSkips()],
    coverage: {
      enabled: true,
      provider: 'istanbul',
      include: ['src/**/*.ts'],
      thresholds: {
        lines: 90,
        functions: 90,
        branches: 90,
        statements: 90,
      },
    },
  },
});
