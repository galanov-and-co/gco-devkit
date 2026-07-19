#!/usr/bin/env node
/**
 * Entry point for the openapi-manifest-check binary.
 * Delegates to the CI manifest divergence check in src/check-manifest-coverage.ts.
 *
 * The bins run under plain `node` and register tsx programmatically, from this
 * package's own dependencies. A `#!/usr/bin/env tsx` shebang would instead look
 * tsx up on PATH, which only works when the *consuming* project happens to
 * depend on tsx: pnpm links only direct dependencies' bins into
 * node_modules/.bin, so tsx being our dependency does not put it on PATH.
 */
import { register } from "tsx/esm/api";

register();

await import("../src/check-manifest-coverage.ts");
