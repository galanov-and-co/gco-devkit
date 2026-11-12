import { NoUnexpectedSkips } from '@galanov-and-co/vitest-no-skips';
import { defineConfig } from 'vitest/config';

// The contract tier (`pnpm test:contract`): a local fake checked against the real service it stands in for, never
// in CI. Today one file, `acceptance/tests/devkit-deploy-door.contract.test.ts`, the fake deploy door against each
// environment's real door; it reads the door tokens from the environment, so it runs under `op run`. Neither
// `vitest.config.ts` (`*.unit.test.ts`) nor `vitest.acceptance.config.ts` (`*.acceptance.test.ts`) globs it.
// `NoUnexpectedSkips` has no allowlist: a skipped case fails the run by name.
export default defineConfig({
  test: {
    environment: 'node',
    include: ['acceptance/**/*.contract.test.ts'],
    passWithNoTests: false,
    fileParallelism: false,
    testTimeout: 60_000,
    hookTimeout: 60_000,
    reporters: ['default', new NoUnexpectedSkips()],
  },
});
