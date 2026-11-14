/**
 * The generated API clients a mobile app imports, primed into a shared scaffold.
 *
 * A mobile app's `src/utils/api-clients.ts` (and its unit test) imports the
 * generated client of every API in `packages/openapi/config.yaml`. No template
 * ships `src/generated`: `create` writes it with the root `openapi:codegen`
 * after its install (`src/create.ts` step 10.1). The shared scaffolds are built
 * without that step, so every acceptance file whose checks read a mobile app's
 * sources — `tsc`, ESLint, Jest, Metro — primes the clients first, as a real
 * project has them.
 *
 * The prime runs per file, not in `globalSetup`: a globalSetup codegen would
 * hand every file the artifacts that the run-tier codegen primes
 * (`run-root-checks`, `run-go-checks`, `run-worker-checks`) must produce
 * themselves, so those primes' proofs would hold nothing even in a single-file
 * run.
 */

import { execFileSync } from 'node:child_process';
import path from 'node:path';
import type { Scenario } from '../scenarios.js';
import { requireCapabilities } from './capabilities.js';
import { runCommand, type CommandResult } from './exec.js';
import type { GeneratedScaffold } from './generate.js';
import { installGoTools } from './go-tools.js';
import { countFilesUnder } from './build.js';

/**
 * An env overlay adding `$GOPATH/bin` to `PATH`: the root `openapi:codegen`
 * drives each Go surface owner's `make openapi-codegen`, which needs the pinned
 * `oapi-codegen`. `runCommand` merges it over `process.env`. Empty without Go.
 */
export function goEnv(): Record<string, string> {
  try {
    const gopath = execFileSync('go', ['env', 'GOPATH'], {
      encoding: 'utf-8',
    }).trim();
    return {
      PATH: `${process.env['PATH'] ?? ''}:${path.join(gopath, 'bin')}`,
    };
  } catch {
    return {};
  }
}

/**
 * The client directories a mobile app of `scenario` imports, under
 * `src/generated/clients/`: the first Go service's and the first Worker's,
 * the surface owners `packages/openapi/config.yaml` lists in its `calls`
 * (`templates/components/mobile/src/utils/api-clients.ts.eta`).
 */
export function mobileClientDirs(scenario: Scenario): string[] {
  return (['go', 'worker'] as const).flatMap((type) => {
    const owner = scenario.components.find((c) => c.type === type);
    return owner ? [`${owner.type}-${owner.name}`] : [];
  });
}

/** True when a mobile app of `scenario` imports a generated client. */
export function mobileNeedsClients(scenario: Scenario): boolean {
  return mobileClientDirs(scenario).length > 0;
}

/** One root `openapi:codegen` per project, shared by every caller in the file. */
const codegenByProject = new Map<string, Promise<CommandResult>>();

/**
 * Run the root `openapi:codegen` in `scaffold` once per project, then prove
 * every mobile app holds every client it imports. Call it on the SHARED
 * scaffold before the rows that read the clients and before any copy, so each
 * `withMutatedCopy` copy carries them.
 *
 * Writes only `src/generated` and the Go `pkg/api` it regenerates in place,
 * which `harness/integrity.ts` excludes as committed-but-regenerated.
 *
 * Memoized per project (the script is project-wide), rejection included, and
 * returns the `CommandResult`. With Go present it first installs the pinned
 * `oapi-codegen` when missing (`installGoTools`), which the Go half's
 * `make openapi-codegen` needs, and the exit code must then be 0. A host
 * without Go cannot run the Go half, so there it fails and only the clients,
 * written after it either way, are proved.
 */
export async function primeGeneratedClients(
  scaffold: GeneratedScaffold,
): Promise<CommandResult> {
  const goPresent = !requireCapabilities('go').skip;
  let codegen = codegenByProject.get(scaffold.projectDir);
  if (!codegen) {
    codegen = (async () => {
      // `runCommand` merges the overlay over `process.env`: only PATH moves.
      const env = goPresent
        ? { PATH: (await installGoTools(['oapi-codegen']))['PATH'] ?? '' }
        : goEnv();
      return runCommand('pnpm', ['run', 'openapi:codegen'], {
        cwd: scaffold.projectDir,
        env,
        timeout: 10 * 60_000,
      });
    })();
    codegenByProject.set(scaffold.projectDir, codegen);
  }
  const result = await codegen;
  const tail = (): string => result.output.slice(-2500);

  if (goPresent && result.exitCode !== 0) {
    throw new Error(
      `root openapi:codegen exited ${result.exitCode} in ${scaffold.projectDir}:\n${tail()}`,
    );
  }

  const missing: string[] = [];
  for (const app of scaffold.scenario.components) {
    if (app.type !== 'mobile') continue;
    for (const client of mobileClientDirs(scaffold.scenario)) {
      const rel = path.join('mobile', app.name, 'src', 'generated', 'clients', client);
      if ((await countFilesUnder(path.join(scaffold.projectDir, rel))) === 0) {
        missing.push(rel);
      }
    }
  }
  if (missing.length > 0) {
    throw new Error(
      `root openapi:codegen (exit ${result.exitCode}) wrote no client under ` +
        `${missing.join(', ')} in ${scaffold.projectDir}:\n${tail()}`,
    );
  }
  return result;
}
