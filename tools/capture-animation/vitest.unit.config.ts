import { NoUnexpectedSkips } from '@galanov-and-co/vitest-no-skips';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    // The shim cases spawn node, and one starts a Playwright launch that fails on a missing browser.
    testTimeout: 30_000,
    reporters: ['default', new NoUnexpectedSkips()],
  },
});
