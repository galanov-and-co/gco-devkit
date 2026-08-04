#!/usr/bin/env node
/**
 * Entry point for the openapi-build binary.
 *
 * Runs under plain `node` and registers tsx from this package's own
 * dependencies — see openapi-manifest-check.mjs for why the TypeScript sources
 * are not executed through a `#!/usr/bin/env tsx` shebang.
 */
import { register } from 'tsx/esm/api';

register();

await import('../src/build.ts');
