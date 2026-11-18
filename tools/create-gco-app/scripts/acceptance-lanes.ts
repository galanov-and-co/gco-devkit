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
 * (`ACCEPTANCE_CONCURRENT_LANES_ENV`), which gives its live-stack setup budget
 * headroom for the other lane on the same host.
 *
 * Takes no arguments: a file filter given to both lanes would leave one of
 * them with no file to run. Run one lane's script to filter.
 */

import type { AcceptanceLane } from '../acceptance/harness/lanes.js';
import { runLane } from './acceptance-lane-run.js';

const LANES: readonly AcceptanceLane[] = ['shared', 'private'];

async function main(args: readonly string[]): Promise<number> {
  if (args.length > 0) {
    console.error(
      'usage: acceptance-lanes.ts (no arguments; filter with test:acceptance:shared or test:acceptance:private)',
    );
    return 2;
  }
  const codes = await Promise.all(LANES.map((lane) => runLane(lane, [], LANES.length)));
  LANES.forEach((lane, i) => console.log(`[${lane}] exit ${String(codes[i])}`));
  return codes.every((code) => code === 0) ? 0 : 1;
}

process.exitCode = await main(process.argv.slice(2));
