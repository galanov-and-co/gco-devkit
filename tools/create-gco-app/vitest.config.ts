import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts', 'scripts/**/*.test.ts'],
    // Integration tests shell out to real toolchains — notably `go mod tidy`
    // when scaffolding a Go component, which downloads modules on a cold cache.
    // Vitest's 5s default is too tight for that; 60s is a safe ceiling that
    // still surfaces a genuine hang. Per-test timeouts (e.g. the create/install
    // e2e tests) override this where they need more.
    testTimeout: 60_000,
    // `testTimeout` does not cover hooks. The e2e suite's `afterEach` removes a
    // tmpdir holding a fully installed `node_modules`, which routinely exceeds
    // Vitest's 10s hook default on a loaded machine — surfacing as a flaky
    // "Hook timed out in 10000ms" with no assertion failure anywhere.
    hookTimeout: 60_000,
  },
});
