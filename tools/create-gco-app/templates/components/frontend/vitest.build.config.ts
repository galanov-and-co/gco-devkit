import { defineConfig } from 'vitest/config';

// The built-output tests: they read `dist/`, so `pnpm build` runs first (`quality:local` orders it).
// noinspection JSUnusedGlobalSymbols
export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/build/**/*.build.test.ts'],
  },
});
