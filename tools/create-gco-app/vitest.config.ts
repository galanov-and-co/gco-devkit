import { NoUnexpectedSkips } from '@galanov-and-co/vitest-no-skips';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    // `acceptance/**/*.unit.test.ts` is the harness's OWN fast coverage — the
    // scaffold-and-execute rows are `*.acceptance.test.ts` and belong to
    // `vitest.acceptance.config.ts`, which globs only those. A harness
    // invariant whose only guard is a 20-minute T3 row is effectively
    // unguarded.
    include: [
      'src/**/*.test.ts',
      'scripts/**/*.test.ts',
      'acceptance/**/*.unit.test.ts',
    ],
    reporters: ['default', new NoUnexpectedSkips()],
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
