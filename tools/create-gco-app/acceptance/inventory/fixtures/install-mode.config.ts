// The vitest config `inventory.unit.test.ts` lists `install-mode.fixture.ts` through.
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: { root: import.meta.dirname, include: ['install-mode.fixture.ts'] },
});
