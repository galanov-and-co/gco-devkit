import { NoUnexpectedSkips } from '@galanov-and-co/vitest-no-skips';
import { defineConfig } from 'vitest/config';

// The bare `vitest run` uses vitest's default glob. This config only adds the
// skip-gate reporter — it deliberately omits `include` so the exact set of
// files that run is unchanged (mirrors packages/openapi-toolkit).
export default defineConfig({
  test: {
    reporters: ['default', new NoUnexpectedSkips()],
  },
});
