#!/usr/bin/env node
/**
 * Entry point for the openapi-check-origin binary: runs `configure({ origin })`'s own check (`parseOrigin` in
 * src/client.ts) on its one argument. Exits 0 and prints nothing on an origin the client accepts; on one it
 * refuses, prints the client's message to stderr and exits 1.
 *
 * Registers tsx from this package's own dependencies — see openapi-manifest-check.mjs for why.
 */
import { register } from 'tsx/esm/api';

register();

const { parseOrigin } = await import('../src/client.ts');

const args = process.argv.slice(2);
if (args.length !== 1) {
  process.stderr.write('Usage: openapi-check-origin <origin>\n');
  process.exit(2);
}
try {
  parseOrigin(args[0]);
} catch (error) {
  process.stderr.write(`${error.message}\n`);
  process.exit(1);
}
