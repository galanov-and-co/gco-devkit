import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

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
 * Tolerant: if `go` isn't installed, warn and continue — scaffolding still
 * succeeds and the user can run `go mod tidy` themselves later.
 *
 * @param componentDir absolute path to the go component directory (the one
 *                     containing `go.mod`).
 */
export async function runGoModTidy(componentDir: string): Promise<void> {
  try {
    await execFileAsync('go', ['mod', 'tidy'], { cwd: componentDir });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.warn(`go mod tidy failed for ${componentDir}: ${message}`);
  }
}
