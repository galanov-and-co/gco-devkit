import { NoUnexpectedSkips } from '@galanov-and-co/vitest-no-skips';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts', 'scripts/**/*.test.ts'],
    reporters: ['default', new NoUnexpectedSkips()],
    // Integration tests shell out to real toolchains — notably `go mod tidy`
    // when scaffolding a Go component, which downloads modules on a cold cache.
    // Vitest's 5s default is too tight for that; 60s is a safe ceiling that
    // still surfaces a genuine hang. Per-test timeouts (e.g. the create/install
    // e2e tests) override this where they need more.
    testTimeout: 60_000,
  },
});
