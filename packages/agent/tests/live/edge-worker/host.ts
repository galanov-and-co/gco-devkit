// The live edge case's host: the Worker built as Wrangler builds one for upload, and Miniflare running the built
// script in the test process with the bindings and the outbound service the case gives.
import { convertV4MiniflareOptions, Miniflare, type Request, type Response } from 'miniflare';
import { execFileSync } from 'node:child_process';
import path from 'node:path';

const PACKAGE = path.join(import.meta.dirname, '../../..');

/** Builds the Worker into `outdir` with `wrangler deploy --dry-run` and returns the script's path. */
export function buildEdgeWorker(outdir: string): string {
  execFileSync(
    path.join(PACKAGE, 'node_modules', '.bin', 'wrangler'),
    [
      'deploy',
      '--dry-run',
      '--config',
      'tests/live/edge-worker/wrangler.jsonc',
      '--outdir',
      outdir,
    ],
    { cwd: PACKAGE, stdio: 'pipe', env: { ...process.env, WRANGLER_SEND_METRICS: 'false' } },
  );
  return path.join(outdir, 'worker.js');
}

export interface EdgeWorkerOptions {
  readonly script: string;
  readonly bindings: Readonly<Record<string, string>>;
  /** Every request the Worker's `fetch` sends arrives here, and nowhere else. */
  readonly outbound: (request: Request) => Promise<Response>;
}

/** Runs the built script in `workerd`. The caller disposes of it. */
export function startEdgeWorker(options: EdgeWorkerOptions): Miniflare {
  // Miniflare's one-Worker options, in the shape its 4.x took them.
  return new Miniflare(
    convertV4MiniflareOptions({
      modules: true,
      // The script's own directory as the root: Miniflare names a module by its path from there, and a script
      // outside the default root, the working directory, fails `workerd`'s start.
      modulesRoot: path.dirname(options.script),
      scriptPath: options.script,
      // The date of tests/live/edge-worker/wrangler.jsonc, with no compatibility flag.
      compatibilityDate: '2026-08-15',
      bindings: { ...options.bindings },
      outboundService: options.outbound,
    }),
  );
}
