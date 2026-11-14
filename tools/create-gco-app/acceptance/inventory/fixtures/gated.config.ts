// The vitest config `inventory.unit.test.ts` lists `gated.fixture.ts` through.
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: { root: import.meta.dirname, include: ['gated.fixture.ts'] },
});
