/**
 * The pinned Go tools a scaffold's Go half runs: `goimports`,
 * `golangci-lint`, `oapi-codegen` and `sqlc`, installed into `$GOPATH/bin`
 * when missing.
 *
 * `run-go-checks`, `run-lefthook` and `run-ci-execution` install all four before
 * their checks. `primeGeneratedClients` and `run-root-checks` install
 * `oapi-codegen` alone before the root `openapi:codegen`, whose Go half
 * (`make openapi-codegen`) needs it, so a host with Go but without the tools
 * still runs it.
 */

import { execFileSync, type ExecFileSyncOptionsWithStringEncoding } from 'node:child_process';
import path from 'node:path';
import { GO_NETWORK_TRIES, goNetworkRetryPause, isGoNetworkFailure } from '../../src/scaffold/go-network.js';
import { runCommand } from './exec.js';

/**
 * The Go tools the Go CI installs, version-pinned exactly as
 * `.github/workflows/gco-go-ci.yml` does — so local ↔ CI ↔ test use the
 * same versions (the pinned-versions rule).
 */
export const GO_TOOLS = {
  goimports: 'golang.org/x/tools/cmd/goimports@v0.33.0',
  'golangci-lint': 'github.com/golangci/golangci-lint/v2/cmd/golangci-lint@v2.16.0',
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

/**
 * Whether `go version -m` output describes a build of `spec` (`<package>@<version>`) by `goVersion`: its
 * `mod` line names the module the package lives in, at the pinned version, and its first line names the Go
 * that built it. A binary built from another version, such as a golangci-lint v1 left in `$GOPATH/bin` once
 * the pin moved to v2, does not match. Nor does one an older Go built: golangci-lint panics on code that
 * needs a newer Go than its own build, and a self-hosted runner keeps `$GOPATH/bin` across a Go bump.
 */
export function buildMatchesPin(versionOutput: string, spec: string, goVersion: string): boolean {
  const builtBy = /^\S+:\s+(go\S+)/.exec(versionOutput);
  if (builtBy?.[1] !== goVersion) return false;
  const at = spec.lastIndexOf('@');
  const pkg = spec.slice(0, at);
  const version = spec.slice(at + 1);
  const mod = /^\s*mod\s+(\S+)\s+(\S+)/m.exec(versionOutput);
  if (!mod) return false;
  const [, modPath, modVersion] = mod;
  return (pkg === modPath || pkg.startsWith(`${modPath}/`)) && modVersion === version;
}

/** Whether the binary at `bin` is a build of the pinned `spec` by the Go now in use. */
function toolAtPin(bin: string, spec: string, env: NodeJS.ProcessEnv): boolean {
  try {
    const opts: ExecFileSyncOptionsWithStringEncoding = { encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'], env };
    const goVersion = execFileSync('go', ['env', 'GOVERSION'], opts).trim();
    return buildMatchesPin(execFileSync('go', ['version', '-m', bin], opts), spec, goVersion);
  } catch {
    return false;
  }
}

/**
 * Ensure the pinned Go tools in `tools` (all four by default) are installed
 * and return an env with `$GOPATH/bin` on `PATH` so `make` finds them.
 * Installs only the ones missing or built from another version or by another Go — idempotent across files in one run.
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
    if (toolAtPin(path.join(bin, name), spec, env)) continue;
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
