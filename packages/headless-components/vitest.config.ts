import { defineConfig } from 'vitest/config';

/** The logic without a page. What needs a browser is in the `*.e2e.test.ts` files, for Playwright. */
export default defineConfig({ test: { include: ['src/**/*.unit.test.ts'] } });
