/**
 * The run's own BuildKit builder, so the build cache its image rows create goes away with the run
 * (gco-devkit#1249).
 *
 * `stopLiveStack`'s `--rmi local` removes the images a row builds, but not their build cache. On the
 * shared default builder that cache stayed behind: one `run-e2e-checks` run grew it by about 14 GB
 * and filled a 78 GB Docker Desktop VM to `ENOSPC` within a run or two. BuildKit cannot prune by who
 * built a record — its prune filters have no label — and a global `docker builder prune` would take
 * every other session's cache on the same Docker with it.
 *
 * So `globalSetup` creates a `docker-container` builder named for its own process and points
 * `BUILDX_BUILDER` at it. The worker forks inherit the variable, and every `docker compose build`,
 * `docker build` and bake under them builds there. `teardown()` removes the builder, which removes
 * its state volume and with it the whole cache. Compose loads each image it builds into the
 * daemon's store, so `up`, `run` and `--rmi local` see the images as before.
 *
 * A run killed before `teardown()` leaves its builder behind. The next run's `setup()` removes every
 * `gco-acceptance-<pid>` builder whose process is gone, so the leak is bounded by one run. A live
 * process's builder is never touched: a concurrent run in another checkout keeps its own.
 *
 * Cost: each run starts cold. Base images are pulled into the builder and every layer is built once
 * per run. Within a run, the rows share the builder's cache as they shared the default one.
 *
 * A leaf module: it imports nothing from the harness barrel.
 */

import { execFile } from 'node:child_process';

/** Every builder this harness creates is named `<prefix><pid>`. */
export const ACCEPTANCE_BUILDER_PREFIX = 'gco-acceptance-';

/** The Buildx variable that selects the builder for `docker build`, bake and `docker compose build`. */
export const BUILDX_BUILDER_ENV = 'BUILDX_BUILDER';

/** What a `docker` invocation returned. `exitCode` is non-zero when the binary could not start. */
export interface DockerResult {
  readonly exitCode: number;
  readonly output: string;
}

export type DockerRunner = (args: readonly string[], timeoutMs: number) => Promise<DockerResult>;

/** Runs `docker <args>`; never rejects. */
export const runDocker: DockerRunner = (args, timeoutMs) =>
  new Promise((resolve) => {
    execFile(
      'docker',
      [...args],
      { timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024 },
      (error, stdout, stderr) => {
        const output = `${stdout}${stderr}`;
        if (error === null) {
          resolve({ exitCode: 0, output });
          return;
        }
        const code = (error as { code?: unknown }).code;
        resolve({ exitCode: typeof code === 'number' ? code : 1, output: output || error.message });
      },
    );
  });

export function acceptanceBuilderName(pid: number = process.pid): string {
  return `${ACCEPTANCE_BUILDER_PREFIX}${pid}`;
}

/** True while `pid` names a live process. `EPERM` is a live process owned by someone else. */
export function processIsAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/**
 * The builder names in `docker buildx ls --format json` output: one JSON object per line. Node
 * names (`<builder>0`) sit inside each object, so they never pass for a builder.
 */
export function parseBuilderNames(lsJson: string): string[] {
  const names: string[] = [];
  for (const line of lsJson.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('{')) continue;
    const name = (JSON.parse(trimmed) as { Name?: unknown }).Name;
    if (typeof name === 'string') names.push(name);
  }
  return names;
}

/** This harness's builders whose creating process is gone, never `self`. */
export function staleAcceptanceBuilders(
  names: readonly string[],
  self: string,
  isAlive: (pid: number) => boolean = processIsAlive,
): string[] {
  const pattern = new RegExp(`^${ACCEPTANCE_BUILDER_PREFIX}(\\d+)$`);
  return names.filter((name) => {
    const pid = pattern.exec(name)?.[1];
    return pid !== undefined && name !== self && !isAlive(Number(pid));
  });
}

/** Removing a builder deletes its state volume, which can hold tens of GB. */
const REMOVE_TIMEOUT_MS = 5 * 60_000;

/**
 * Remove the builder and its state, cache included. Never throws: a failure is logged with the
 * command to finish it by hand, and the next run's `startAcceptanceBuilder` retries it.
 */
export async function stopAcceptanceBuilder(
  name: string,
  run: DockerRunner = runDocker,
): Promise<boolean> {
  const result = await run(['buildx', 'rm', '--force', name], REMOVE_TIMEOUT_MS);
  if (result.exitCode === 0) {
    console.log(`[build-cache] removed builder ${name} and its build cache`);
    return true;
  }
  console.warn(
    `[build-cache] could not remove builder ${name} (exit ${result.exitCode}); its build cache is ` +
      `still on disk. The next acceptance run removes it, or run \`docker buildx rm --force ${name}\`:\n` +
      result.output.slice(-2000),
  );
  return false;
}

export interface StartBuilderOptions {
  readonly run?: DockerRunner;
  readonly env?: NodeJS.ProcessEnv;
  readonly pid?: number;
  readonly isAlive?: (pid: number) => boolean;
}

/**
 * Remove stale builders from killed runs, create this run's builder and export it in
 * `BUILDX_BUILDER`. Returns the builder name, or `undefined` on a host without Buildx, where no
 * image row can build anyway. Throws when Buildx is there but the builder cannot be created:
 * building on the default builder instead would bring the leak back without a word.
 */
export async function startAcceptanceBuilder(
  opts: StartBuilderOptions = {},
): Promise<string | undefined> {
  const run = opts.run ?? runDocker;
  const env = opts.env ?? process.env;
  const name = acceptanceBuilderName(opts.pid);

  const ls = await run(['buildx', 'ls', '--format', 'json'], 60_000);
  if (ls.exitCode !== 0) {
    console.log(
      `[build-cache] docker buildx is not available (exit ${ls.exitCode}); no builder created, ` +
        'and no image row can build on this host',
    );
    return undefined;
  }
  for (const stale of staleAcceptanceBuilders(parseBuilderNames(ls.output), name, opts.isAlive)) {
    console.log(
      `[build-cache] removing builder ${stale}, left by a run that ended without teardown`,
    );
    await stopAcceptanceBuilder(stale, run);
  }

  const create = await run(
    ['buildx', 'create', '--name', name, '--driver', 'docker-container'],
    60_000,
  );
  if (create.exitCode !== 0) {
    throw new Error(
      `[build-cache] could not create the run's builder ${name} (exit ${create.exitCode}):\n` +
        create.output.slice(-2000),
    );
  }
  env[BUILDX_BUILDER_ENV] = name;
  console.log(`[build-cache] builds go to ${name} (${BUILDX_BUILDER_ENV}); teardown removes it`);
  return name;
}
