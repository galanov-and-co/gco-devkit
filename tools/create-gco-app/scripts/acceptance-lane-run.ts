/**
 * Run one acceptance lane's script (`acceptance/harness/lanes.ts`) as a child process, each line of its output
 * prefixed with the lane. `test:acceptance` and `test:acceptance:affected` run their lanes through it.
 */

import { spawn } from 'node:child_process';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import type { AcceptanceLane } from '../acceptance/harness/lanes.js';
import { ACCEPTANCE_CONCURRENT_LANES_ENV } from '../acceptance/harness/live-stack-timeout.js';

const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/**
 * Run `test:acceptance:<lane>` over `files` (every file of the lane when empty), telling it how many lanes run at once
 * (`ACCEPTANCE_CONCURRENT_LANES_ENV`); resolves to its exit code, 1 for a signal or a failed start.
 */
export function runLane(lane: AcceptanceLane, files: readonly string[], laneCount: number): Promise<number> {
  return new Promise((resolve) => {
    const child = spawn('pnpm', ['run', '--silent', `test:acceptance:${lane}`, ...files], {
      cwd: PACKAGE_ROOT,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, [ACCEPTANCE_CONCURRENT_LANES_ENV]: String(laneCount) },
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
