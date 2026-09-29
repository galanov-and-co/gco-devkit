import { NoUnexpectedSkips } from '@galanov-and-co/vitest-no-skips';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    // 30 s, not 10 s: two cheap cases here (a `ts.createProgram` over the built barrel, a
    // blind sheet emission into a temp study) took 10.7 s and 13.0 s inside `Build & Test`
    // on an oversubscribed CI host and failed the required check (gco-devkit#635). 30 s is
    // about 2.3x the worst observed time and still bounds a hang.
    testTimeout: 30_000,
    reporters: ['default', new NoUnexpectedSkips()],
  },
});
