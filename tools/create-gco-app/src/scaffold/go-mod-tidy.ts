import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { GO_NETWORK_TRIES, goNetworkRetryPause, isGoNetworkFailure } from './go-network.js';

const execFileAsync = promisify(execFile);

/** Runs `go mod tidy` in `cwd`, rejecting when it fails. {@link runGoModTidy} takes another in tests. */
export type GoModTidyExec = (cwd: string) => Promise<unknown>;

const execGoModTidy: GoModTidyExec = (cwd) => execFileAsync('go', ['mod', 'tidy'], { cwd });

const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Run `go mod tidy` in a single go component directory.
 *
 * Go components scaffold a `go.mod` (rendered from `go.mod.eta`) but no
 * `go.sum`. Without `go mod tidy`, the first `go build` / `golangci-lint` /
 * `make quality` run fails because transitive dependencies aren't pinned —
 * e.g. `caarlos0/env/v11` not being downloaded surfaces as `undefined: env`
 * in `pkg/config/config.go`, which looks like a missing import but is
 * actually a typecheck cascade. Run after the component is scaffolded so
 * `go.sum` exists in the initial git commit.
 *
 * A run that failed on the network (`isGoNetworkFailure`: the module proxy or
 * sum.golang.org unreachable, timing out or resetting the stream) is retried
 * after a pause, up to `GO_NETWORK_TRIES` runs (gco-devkit#1704).
 *
 * Tolerant: if `go` isn't installed, the error is not a network one, or the
 * network retries run out, warn and continue — scaffolding still succeeds and
 * the user can run `go mod tidy` themselves later.
 *
 * @param componentDir absolute path to the go component directory (the one
 *                     containing `go.mod`).
 */
export async function runGoModTidy(
  componentDir: string,
  exec: GoModTidyExec = execGoModTidy,
  sleep: (ms: number) => Promise<void> = delay,
): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      await exec(componentDir);
      return;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const network = isGoNetworkFailure(message);
      if (network && attempt < GO_NETWORK_TRIES) {
        const pause = goNetworkRetryPause(attempt);
        console.warn(`go mod tidy failed on the network for ${componentDir} (try ${attempt}); retrying in ${pause} ms`);
        await sleep(pause);
        continue;
      }
      const tries = network ? ` after ${attempt} tries on a network error` : '';
      console.warn(`go mod tidy failed for ${componentDir}${tries}: ${message}`);
      return;
    }
  }
}
