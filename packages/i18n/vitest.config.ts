import { NoUnexpectedSkips } from '@galanov-and-co/vitest-no-skips';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['src/**/*.unit.test.ts', 'test/**/*.integration.test.ts'],
    globals: true,
    // One worker on CI: a fleet slot reports its host's 4 CPUs and shares them with three other slots, so Vitest
    // started three workers there and one walk's `beforeAll` ran past its timeout (`test/timeouts.ts`).
    ...(process.env['CI'] ? { maxWorkers: 1 } : {}),
    reporters: ['default', new NoUnexpectedSkips()],
  },
});
