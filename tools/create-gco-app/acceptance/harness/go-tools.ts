/**
 * The pinned Go tools a scaffold's Go half runs (§6.8): `goimports`,
 * `golangci-lint`, `oapi-codegen` and `sqlc`, installed into `$GOPATH/bin`
 * when missing.
 *
 * `run-go-checks`, `run-lefthook` and `run-ci-execution` install all four before
 * their checks. `primeGeneratedClients` and `run-root-checks` install
 * `oapi-codegen` alone before the root `openapi:codegen`, whose Go half
 * (`make openapi-codegen`) needs it, so a host with Go but without the tools
 * still runs it.
 */

import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { GO_NETWORK_TRIES, goNetworkRetryPause, isGoNetworkFailure } from '../../src/scaffold/go-network.js';
import { runCommand } from './exec.js';

/**
 * The Go tools the Go CI installs, version-pinned exactly as
 * `.github/workflows/gco-go-ci.yml` does — so local ↔ CI ↔ test use the
 * same versions (§6.8 pinned-versions rule).
 */
export const GO_TOOLS = {
  goimports: 'golang.org/x/tools/cmd/goimports@v0.33.0',
  'golangci-lint': 'github.com/golangci/golangci-lint/cmd/golangci-lint@v1.64.8',
  'oapi-codegen': 'github.com/oapi-codegen/oapi-codegen/v2/cmd/oapi-codegen@v2.9.0',
  sqlc: 'github.com/sqlc-dev/sqlc/cmd/sqlc@v1.29.0',
} as const;

/** A pinned Go tool, by binary name. */
export type GoTool = keyof typeof GO_TOOLS;

/** `$GOPATH/bin` — where `go install` drops the pinned tool binaries. */
export function goBin(): string {
  const gopath = execFileSync('go', ['env', 'GOPATH'], {
    encoding: 'utf-8',
  }).trim();
  return path.join(gopath, 'bin');
}

/**
 * An env overlay appending `$GOPATH/bin` to `PATH`: the root `openapi:codegen`
 * drives each Go surface owner's `make openapi-codegen`, which needs the pinned
 * `oapi-codegen`. `runCommand` merges it over `process.env`. Empty without Go.
 */
export function goEnv(): Record<string, string> {
  try {
    return { PATH: `${process.env['PATH'] ?? ''}:${goBin()}` };
  } catch {
    return {};
  }
}

/** Whether a binary already resolves on the current PATH (+ $GOPATH/bin). */
function toolPresent(bin: string, env: NodeJS.ProcessEnv): boolean {
  try {
    execFileSync(bin, ['--version'], { stdio: 'ignore', env });
    return true;
  } catch {
    try {
      execFileSync(bin, ['version'], { stdio: 'ignore', env });
      return true;
    } catch {
      return false;
    }
  }
}

/**
 * Ensure the pinned Go tools in `tools` (all four by default) are installed
 * and return an env with `$GOPATH/bin` on `PATH` so `make` finds them.
 * Installs only the missing ones — idempotent across files in one run.
 */
export async function installGoTools(
  tools: readonly GoTool[] = Object.keys(GO_TOOLS) as GoTool[],
): Promise<NodeJS.ProcessEnv> {
  const bin = goBin();
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    PATH: `${process.env['PATH'] ?? ''}:${bin}`,
  };
  for (const name of tools) {
    const spec = GO_TOOLS[name];
    if (toolPresent(path.join(bin, name), env)) continue;
    await goInstall(spec);
  }
  return env;
}

const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * `go install <spec>`, retried after a pause when it failed on the network (`isGoNetworkFailure`, shared
 * with `runGoModTidy`), up to `GO_NETWORK_TRIES` runs. Throws at once on any other failure, a build error included,
 * and on a run the timeout killed: eight more minutes would not make it pass.
 */
export async function goInstall(
  spec: string,
  run: typeof runCommand = runCommand,
  sleep: (ms: number) => Promise<void> = delay,
): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    const result = await run('go', ['install', spec], {
      cwd: process.cwd(),
      timeout: 8 * 60_000,
    });
    if (result.exitCode === 0) return;
    const network = !result.timedOut && isGoNetworkFailure(result.output);
    if (network && attempt < GO_NETWORK_TRIES) {
      const pause = goNetworkRetryPause(attempt);
      console.log(`[go-tools] go install ${spec} failed on the network (try ${attempt}); retrying in ${pause} ms`);
      await sleep(pause);
      continue;
    }
    const tries = network ? ` after ${attempt} tries on a network error` : '';
    throw new Error(`go install ${spec} failed (exit ${result.exitCode})${tries}:\n` + result.output);
  }
}
