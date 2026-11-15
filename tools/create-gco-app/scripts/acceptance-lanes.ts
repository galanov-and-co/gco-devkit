#!/usr/bin/env tsx
/**
 * Run both acceptance lanes at once (`acceptance/harness/lanes.ts`).
 *
 *   tsx scripts/acceptance-lanes.ts
 *
 * Starts `test:acceptance:shared` and `test:acceptance:private` together, each
 * line of their output prefixed with its lane, and exits non-zero when either
 * lane does. The private lane skips the shared build, so its files run while
 * the shared lane is still building. Each lane is told how many run at once
 * (`ACCEPTANCE_CONCURRENT_LANES_ENV`), so its live-stack setup budget allows
 * for the other lane's load on the same Docker VM.
 *
 * Takes no arguments: a file filter given to both lanes would leave one of
 * them with no file to run. Run one lane's script to filter.
 */

import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import type { AcceptanceLane } from '../acceptance/harness/lanes.js';
import { ACCEPTANCE_CONCURRENT_LANES_ENV } from '../acceptance/harness/live-stack-timeout.js';

const LANES: readonly AcceptanceLane[] = ['shared', 'private'];

/** Run one lane's script; resolves to its exit code (1 for a signal). */
function runLane(lane: AcceptanceLane): Promise<number> {
  return new Promise((resolve) => {
    const child = spawn('pnpm', ['run', '--silent', `test:acceptance:${lane}`], {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, [ACCEPTANCE_CONCURRENT_LANES_ENV]: String(LANES.length) },
    });
    for (const [stream, out] of [
      [child.stdout, process.stdout],
      [child.stderr, process.stderr],
    ] as const) {
      createInterface({ input: stream }).on('line', (line) => out.write(`[${lane}] ${line}\n`));
    }
    child.on('error', (err) => {
      process.stderr.write(`[${lane}] could not start: ${err.message}\n`);
      resolve(1);
    });
    child.on('close', (code) => resolve(code ?? 1));
  });
}

async function main(args: readonly string[]): Promise<number> {
  if (args.length > 0) {
    console.error(
      'usage: acceptance-lanes.ts (no arguments; filter with test:acceptance:shared or test:acceptance:private)',
    );
    return 2;
  }
  const codes = await Promise.all(LANES.map(runLane));
  LANES.forEach((lane, i) => console.log(`[${lane}] exit ${String(codes[i])}`));
  return codes.every((code) => code === 0) ? 0 : 1;
}

process.exitCode = await main(process.argv.slice(2));
