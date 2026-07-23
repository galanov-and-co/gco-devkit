import { defineConfig } from 'vitest/config';

import { NoUnexpectedSkips } from './index.js';

// Dogfood: the skip-gate guards its own suite too. Its tests have no skips, so
// this stays green — but if one were ever added un-gated, the gate would catch
// it here just as it does in every other CI-scope package.
export default defineConfig({
  test: {
    reporters: ['default', new NoUnexpectedSkips()],
  },
});
