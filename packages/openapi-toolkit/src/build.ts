/**
 * Implementation of the openapi-build binary (bin/openapi-build.mjs).
 *
 * Usage:
 *   openapi-build --package-dir <path>          — lint → clean → bundle
 *   openapi-build --package-dir <path> --check  — snapshot → rebuild → diff → restore; see build-check.ts for the
 *                                                 states it can end in and their exit codes
 *
 * --package-dir is resolved against process.cwd().
 */

import path from 'node:path';

import { runCheck } from './build-check.js';
import { bundleSpecs } from './bundle-specs.js';
import { cleanDist } from './clean-dist.js';
import { lintSpecs } from './lint-specs.js';

// ---------------------------------------------------------------------------
// Argument parsing
// ---------------------------------------------------------------------------

function parseArgs(argv: string[]): { packageDir: string; check: boolean } {
  const args = argv.slice(2);
  let packageDirRaw = '';
  let check = false;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    const next = args[i + 1];
    if (arg === '--package-dir' && next !== undefined) {
      packageDirRaw = next;
      i++;
    } else if (arg === '--check') {
      check = true;
    }
  }

  if (!packageDirRaw) {
    throw new Error('Missing required argument: --package-dir');
  }

  const packageDir = path.resolve(process.cwd(), packageDirRaw);
  return { packageDir, check };
}

// ---------------------------------------------------------------------------
// Build pipeline
// ---------------------------------------------------------------------------

async function runBuild(packageDir: string): Promise<void> {
  await lintSpecs(packageDir);
  await cleanDist(packageDir);
  await bundleSpecs(packageDir);
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function main(): Promise<void> {
  const { packageDir, check } = parseArgs(process.argv);

  if (check) {
    process.exit(await runCheck(packageDir, runBuild));
  } else {
    await runBuild(packageDir);
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
