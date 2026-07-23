import { defineConfig } from 'vitest/config';

import { NoUnexpectedSkips } from './dist/index.js';

// Dogfood: the skip-gate guards its own suite too. Its tests have no skips, so
// this stays green — but if one were ever added un-gated, the gate would catch
// it here just as it does in every other CI-scope package. The reporter is
// imported from the BUILT `dist/` output (what consumers resolve), so the suite
// runs `build` first (see the `test`/`quality:local` scripts).
export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    reporters: ['default', new NoUnexpectedSkips()],
  },
});
