#!/usr/bin/env node
import { main } from './lib.js';

try {
  main(process.argv.slice(2));
} catch (error: unknown) {
  console.error(`Failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
