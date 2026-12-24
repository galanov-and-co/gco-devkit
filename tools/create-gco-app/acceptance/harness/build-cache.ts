/**
 * The run's own BuildKit builder, so the build cache its image rows create goes away with the run.
 *
 * `stopLiveStack`'s `--rmi local` removes the images a row builds, but not their build cache. On the
 * shared default builder that cache stayed behind: one `run-e2e-checks` run grew it by about 14 GB
 * and filled a 78 GB Docker Desktop VM to `ENOSPC` within a run or two. BuildKit cannot prune by who
 * built a record — its prune filters have no label — and a global `docker builder prune` would take
 * every other session's cache on the same Docker with it.
 *
 * So `globalSetup` creates a `docker-container` builder of its own and points `BUILDX_BUILDER` at
 * it. The worker forks inherit the variable, and every `docker compose build` (bake or not),
 * `docker build` and `docker buildx build` under them builds there. The builder is created with
 * `default-load=true`, so every build is loaded into the daemon's image store, a plain `docker build`
 * included; `up`, `run` and `--rmi local` see the images as before. `teardown()` removes the builder,
 * which removes its state volume and with it the whole cache.
 *
 * The disk a run takes is bounded per test file, not per run:
 * - One image file builds at a time per Docker engine. Each image file takes its turn in a
 *   `beforeAll` of its own ({@link takeImageFileTurn}, timeout {@link IMAGE_FILE_HOOK_TIMEOUT_MS}):
 *   it waits while another run is inside an image file, then needs {@link IMAGE_FILE_NEED_GB} free,
 *   or the figure the file passes to `reserveImageFile({ needGb })` (35 GB for the e2e file, 10 GB
 *   for the visual file),
 *   or fails with the shortfall. The wait never counts against a build's or a test's own timeout,
 *   and while the file holds its turn its builds ask Docker nothing about it.
 * - When a file ends, {@link pruneAcceptanceBuilder} empties and stops the builder, so the cache
 *   holds one file's layers at most. Within a file every layer stays, unless the file names the
 *   services it builds again (`startLiveStack`'s `rebuilds`): then {@link emptyAcceptanceBuilder}
 *   runs after each batch of the others. The e2e row names its website and its API Worker, and
 *   asserts that the website's rebuild finds its `pnpm install` layer cached.
 * - BuildKit's GC caps the builder at {@link BUILDER_MAX_USED_MB}, above the largest file's cache.
 *   Its free-space floor is off: it counts every session's data on the disk.
 *
 * `default-load=true` keeps a second copy of every image in the daemon's store, so a file takes its
 * builder cache plus its loaded images; {@link IMAGE_FILE_NEED_GB} counts both.
 *
 * The name is `gco-acceptance-<host>-<pid>-<start>`: a tag of the pid namespace (see
 * {@link hostIdentity}), the pid and the process start time in epoch seconds. A run killed before
 * `teardown()` and its exit hook leaves its builder behind; the next run in the same pid namespace
 * removes every such builder whose process is gone or whose pid now belongs to a process started
 * at another time. It keeps, and logs, a live run's builder, another namespace's, and one whose
 * process start `ps` cannot read: a wrong keep leaks until a later run, a wrong removal breaks a
 * live run.
 *
 * Cost: each image file starts cold. Base images are pulled into the builder, which ignores the
 * daemon's image store and its `registry-mirrors`. The builder's config ({@link BUILDKITD_CONFIG_PATH})
 * lists mirror.gcr.io first for `docker.io`; BuildKit falls back to Docker Hub on a miss or an error
 * (gco-devkit#1297).
 *
 * A leaf module: it imports nothing from the harness barrel.
 */

import { execFile, execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, readlinkSync } from 'node:fs';
import { hostname } from 'node:os';
import { fileURLToPath } from 'node:url';

/** Every builder this harness creates starts with this prefix. */
export const ACCEPTANCE_BUILDER_PREFIX = 'gco-acceptance-';

/** The Buildx variable that selects the builder for `docker build`, bake and `docker compose build`. */
export const BUILDX_BUILDER_ENV = 'BUILDX_BUILDER';

/**
 * The most cache the run's builder keeps between builds, in MB: a backstop above the largest file's
 * cache, so GC never evicts a layer the file still uses. The e2e row's file outgrew 20,000 MB: GC
 * evicted its website's `pnpm install` layer, and the rebuild that asserts the layer cached failed
 * (gco-devkit#1915). Left to grow, its cache reached 26.79GB on CI and 24.04GB locally, both on runs
 * that did not finish (gco-devkit#1930), so 30,000 is a margin over figures that are not yet a peak.
 * That file now empties its builder between batches and held 10.68GB at most (2026-12-16).
 */
export const BUILDER_MAX_USED_MB = 30_000;

/**
 * GC's free-space floor, in MB: 0 turns it off. Leaving the value out would bring back BuildKit's
 * 16 GB default, which counts every session's data on the disk.
 */
export const BUILDER_MIN_FREE_MB = 0;

/**
 * The free Docker disk an image-building file needs by default, in GB: its builder cache plus the
 * images `default-load` keeps a second copy of. The postgres-database, dev-image-start and
 * d1-schema-from-source files take it; their caches were 6.9, 12.8 and 7.4 GB at the file's end on CI
 * (gco-devkit#1930). The e2e file passes {@link E2E_IMAGE_FILE_NEED_GB}, the visual file its own figure.
 * Four runners can share one host disk, each with its own Docker engine, so a figure above a file's
 * need fails it while a sibling runner's file holds the disk.
 */
export const IMAGE_FILE_NEED_GB = 30;

/**
 * The free Docker disk the e2e row's file needs, in GB. From its turn to its peak it took 29.5 GB on
 * CI (2026-12-16): its ten images in one copy, the cache of the two services it builds again, and the
 * stack's volumes. 35 leaves a margin over that one run.
 */
export const E2E_IMAGE_FILE_NEED_GB = 35;

/** How long a file's first build waits for another run's image file before it fails. */
export const DISK_WAIT_MS = 30 * 60_000;

/** How often a waiting file reads the disk and the running builders again. */
export const DISK_POLL_MS = 30_000;

/**
 * Exported in `BUILDX_BUILDER` when the run could not create its own builder: no builder has this
 * name, so a later build fails loudly instead of landing on the default builder, the leak of #1249.
 * Commands that build nothing do not read it.
 */
export const UNRESOLVABLE_BUILDER = 'gco-acceptance-none';

/** The timeout of every quick `docker` call: probes, `ls`, `create`, `ps`, `stop`. */
export const DOCKER_CALL_TIMEOUT_MS = 60_000;

/** What GC never trims below, in MB. */
export const BUILDER_RESERVED_MB = 1_000;

/**
 * The builder's BuildKit config: `docker.io` through mirror.gcr.io. An explicit config replaces the
 * user's `buildkitd.default.toml` for this builder only, and `--buildkitd-flags` override it.
 */
export const BUILDKITD_CONFIG_PATH = fileURLToPath(new URL('./buildkitd.acceptance.toml', import.meta.url));

/** The `buildx create` arguments after `--name <name>`. */
export const BUILDER_CREATE_ARGS: readonly string[] = [
  '--driver',
  'docker-container',
  '--driver-opt',
  'default-load=true',
  '--buildkitd-config',
  BUILDKITD_CONFIG_PATH,
  '--buildkitd-flags',
  // The first flag is the docker-container driver's default, which a custom flag list replaces.
  `--allow-insecure-entitlement=network.host --oci-worker-gc --oci-worker-gc-keepstorage=${BUILDER_RESERVED_MB},${BUILDER_MIN_FREE_MB},${BUILDER_MAX_USED_MB}`,
];

/**
 * How far a start time in a name and one read back from `ps` may differ and still name the same
 * process. Rounding needs ~1 s, but Linux `ps` derives wall time from the boot clock, so a clock
 * step between two runs shifts it. A reused pid belongs to a process that started after the
 * original died, so a wide margin stays safe against reuse.
 */
export const START_TOLERANCE_S = 60;

/** What a `docker` invocation returned. `exitCode` is 1 when the binary could not start or timed out. */
export interface DockerResult {
  readonly exitCode: number;
  readonly output: string;
}

export type DockerRunner = (args: readonly string[], timeoutMs: number) => Promise<DockerResult>;

/** Runs `<file> <args>`; never rejects. Exported for `build-cache.unit.test.ts`'s stdin row. */
export function runFile(file: string, args: readonly string[], timeoutMs: number): Promise<DockerResult> {
  return new Promise((resolve) => {
    const child = execFile(
      file,
      [...args],
      { timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024 },
      (error, stdout, stderr) => {
        const output = `${stdout}${stderr}`;
        if (error === null) {
          resolve({ exitCode: 0, output });
          return;
        }
        const code = (error as { code?: unknown }).code;
        // An exit code means the program ran, and its (possibly empty) output is the answer. Without
        // one (ENOENT, a timeout) the error is all there is to report.
        if (typeof code === 'number') resolve({ exitCode: code, output });
        else resolve({ exitCode: 1, output: output || error.message });
      },
    );
    // `execFile` ignores a `stdio` option and leaves stdin an open pipe, so end it:
    // a prompting command sees EOF instead of hanging (gco-devkit#1272).
    child.stdin?.end();
  });
}

/** Runs `docker <args>`; never rejects. */
export const runDocker: DockerRunner = (args, timeoutMs) => runFile('docker', args, timeoutMs);

/** The identity a builder name carries. */
export interface BuilderOwner {
  readonly host: string;
  readonly pid: number;
  readonly start: number;
}

/** A machine identifier and where it was read from. */
export interface MachineId {
  readonly value: string;
  readonly source: string;
}

/** Where a pid's meaning comes from: the machine, and on Linux the pid namespace. */
export interface IdentitySources {
  readonly machineId: () => MachineId | undefined;
  readonly pidNamespace: () => string | undefined;
  readonly hostname: () => string;
}

const attempt = (read: () => string): string | undefined => {
  try {
    return read().trim() || undefined;
  } catch {
    return undefined;
  }
};

export const MACHINE_ID_PATH = '/etc/machine-id';

/**
 * `/etc/machine-id`, or `undefined` unless it holds 32 lowercase hex characters: an image can ship
 * the file empty or as `uninitialized`, and every container from that image would share it.
 */
export function readEtcMachineId(
  read: (path: string) => string = (path) => readFileSync(path, 'utf8'),
): string | undefined {
  const id = attempt(() => read(MACHINE_ID_PATH));
  return id !== undefined && /^[0-9a-f]{32}$/.test(id) ? id : undefined;
}

/** The `IOPlatformUUID` in `ioreg -rd1 -c IOPlatformExpertDevice` output. */
export function parsePlatformUuid(ioreg: string): string | undefined {
  return /"IOPlatformUUID" = "([^"]+)"/.exec(ioreg)?.[1];
}

/** macOS's hardware UUID; `undefined` where `ioreg` is missing. */
export function readPlatformUuid(
  ioreg: () => string = () =>
    execFileSync('ioreg', ['-rd1', '-c', 'IOPlatformExpertDevice'], {
      encoding: 'utf8',
      timeout: 10_000,
      stdio: ['ignore', 'pipe', 'ignore'],
    }),
): string | undefined {
  return parsePlatformUuid(attempt(ioreg) ?? '');
}

/** This process's pid namespace on Linux, as `pid:[<inode>]`; `undefined` elsewhere. */
export function readPidNamespace(
  readlink: (path: string) => string = (path) => readlinkSync(path),
): string | undefined {
  return attempt(() => readlink('/proc/self/ns/pid'));
}

export const defaultIdentitySources: IdentitySources = {
  machineId: () => {
    const etc = readEtcMachineId();
    if (etc !== undefined) return { value: etc, source: MACHINE_ID_PATH };
    const uuid = readPlatformUuid();
    return uuid === undefined ? undefined : { value: uuid, source: 'IOPlatformUUID' };
  },
  pidNamespace: () => readPidNamespace(),
  hostname,
};

/** The identity string a host tag hashes, and a description of where it came from, for the log. */
export interface HostIdentity {
  readonly identity: string;
  readonly source: string;
}

/**
 * What scopes this process's pids: the machine (`/etc/machine-id`, or `IOPlatformUUID` on macOS;
 * the hostname only when neither exists) plus, on Linux, the pid-namespace inode. A pid means the
 * same process only within one namespace on one machine. The machine part separates hosts sharing
 * a remote daemon, whose initial namespaces all have the same inode; the namespace part separates
 * containers on one machine. The daemon's own ID scopes neither, since every client of the daemon
 * shares it.
 */
export function resolveHostIdentity(
  sources: IdentitySources = defaultIdentitySources,
): HostIdentity {
  const machine = sources.machineId();
  const namespace = sources.pidNamespace();
  return {
    identity: `${machine?.value ?? sources.hostname()}|${namespace ?? ''}`,
    source:
      (machine?.source ?? 'hostname (no machine id)') +
      (namespace === undefined ? '' : ` and ${namespace}`),
  };
}

export function hostIdentity(sources: IdentitySources = defaultIdentitySources): string {
  return resolveHostIdentity(sources).identity;
}

/** Six hex characters of the identity's SHA-256: names stay short and valid. */
export function hostTag(identity: string = hostIdentity()): string {
  return createHash('sha256').update(identity).digest('hex').slice(0, 6);
}

/** This process, in epoch seconds since it started. */
export function selfOwner(host: string = hostTag()): BuilderOwner {
  return {
    host,
    pid: process.pid,
    start: Math.round(Date.now() / 1000 - process.uptime()),
  };
}

export function acceptanceBuilderName(owner: BuilderOwner): string {
  return `${ACCEPTANCE_BUILDER_PREFIX}${owner.host}-${owner.pid}-${owner.start}`;
}

/** The owner a harness builder name carries, or `undefined` for any other builder. */
export function parseBuilderOwner(name: string): BuilderOwner | undefined {
  const match = new RegExp(`^${ACCEPTANCE_BUILDER_PREFIX}([0-9a-f]{6})-(\\d+)-(\\d+)$`).exec(name);
  const [, host, pid, start] = match ?? [];
  if (host === undefined || pid === undefined || start === undefined) return undefined;
  return { host, pid: Number(pid), start: Number(start) };
}

/** True while `pid` names a live process. `EPERM` is a live process owned by someone else. */
export function processIsAlive(
  pid: number,
  kill: (pid: number, signal: number) => unknown = (p, signal) => process.kill(p, signal),
): boolean {
  try {
    kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** Seconds in a `ps -o etime=` value: `[[dd-]hh:]mm:ss`. `undefined` when it is not one. */
export function parseEtime(etime: string): number | undefined {
  const match = /^(?:(?:(\d+)-)?(\d+):)?(\d+):(\d+)$/.exec(etime.trim());
  if (match === null) return undefined;
  const [, days, hours, minutes, seconds] = match;
  return (
    Number(days ?? 0) * 86_400 + Number(hours ?? 0) * 3_600 + Number(minutes) * 60 + Number(seconds)
  );
}

/**
 * When `pid` started, in epoch seconds; `'gone'` when `ps` reports no such process (exit 1, no
 * output); `'unknown'` when `ps` could not answer (missing, or BusyBox without `-p`).
 */
export type StartLookup = (pid: number) => Promise<number | 'gone' | 'unknown'>;

export type FileRunner = (
  file: string,
  args: readonly string[],
  timeoutMs: number,
) => Promise<DockerResult>;

export function makeProcessStartedAt(run: FileRunner = runFile): StartLookup {
  return async (pid) => {
    const result = await run('ps', ['-o', 'etime=', '-p', String(pid)], 10_000);
    if (result.exitCode === 1 && result.output.trim() === '') return 'gone';
    const elapsed = result.exitCode === 0 ? parseEtime(result.output) : undefined;
    return elapsed === undefined ? 'unknown' : Math.round(Date.now() / 1000) - elapsed;
  };
}

export const processStartedAt: StartLookup = makeProcessStartedAt();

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

/** A harness builder left alone, and why. */
export interface KeptBuilder {
  readonly name: string;
  readonly reason: string;
}

export const KEPT_OTHER_HOST = 'another host or pid namespace owns it';
export const KEPT_LIVE = 'its run is still live';
export const KEPT_UNREADABLE = 'ps could not read its process start';

export interface BuilderSweep {
  /** Builders to remove: this host's, whose process is gone or was replaced by another. */
  readonly stale: string[];
  /** Harness builders left alone: a live run's, another namespace's, or one `ps` cannot read. */
  readonly kept: KeptBuilder[];
}

export interface SweepOptions {
  readonly isAlive?: (pid: number) => boolean;
  readonly startedAt?: StartLookup;
  /**
   * False: judge by the pid alone, and keep every live one ({@link KEPT_PID_LIVE}). The start in a
   * builder's name is wall-clock time, so a clock step over {@link START_TOLERANCE_S} makes a live
   * run read as a reused pid; only the startup sweep, which runs once, compares it.
   */
  readonly compareStart?: boolean;
}

export const KEPT_PID_LIVE = 'its pid is still live';

/**
 * Sort this harness's builders into stale and kept, relative to `self`. A builder named exactly
 * `self` is stale: this process has not created its builder yet, so that one is a leftover.
 */
export async function sweepAcceptanceBuilders(
  names: readonly string[],
  self: BuilderOwner,
  opts: SweepOptions = {},
): Promise<BuilderSweep> {
  const isAlive = opts.isAlive ?? processIsAlive;
  const startedAt = opts.startedAt ?? processStartedAt;
  const stale: string[] = [];
  const kept: KeptBuilder[] = [];
  for (const name of names) {
    const owner = parseBuilderOwner(name);
    if (owner === undefined) continue;
    if (owner.host !== self.host) {
      kept.push({ name, reason: KEPT_OTHER_HOST });
      continue;
    }
    if (name === acceptanceBuilderName(self)) {
      stale.push(name);
      continue;
    }
    if (!isAlive(owner.pid)) {
      stale.push(name);
      continue;
    }
    if (opts.compareStart === false) {
      kept.push({ name, reason: KEPT_PID_LIVE });
      continue;
    }
    const start = await startedAt(owner.pid);
    if (start === 'unknown') kept.push({ name, reason: KEPT_UNREADABLE });
    else if (start === 'gone' || Math.abs(start - owner.start) > START_TOLERANCE_S)
      stale.push(name);
    else kept.push({ name, reason: KEPT_LIVE });
  }
  return { stale, kept };
}

/** Removing or pruning a builder deletes its cache, which can hold tens of GB. */
export const REMOVE_TIMEOUT_MS = 5 * 60_000;

/**
 * The longest {@link stopAcceptanceBuilder} takes: `buildx rm`, then, for a builder another buildx
 * store holds, the container and its state volume.
 */
export const REMOVE_BOUND_MS = 2 * REMOVE_TIMEOUT_MS + DOCKER_CALL_TIMEOUT_MS;

/**
 * Remove the builder and its state, cache included. Never throws: a failure is logged with the
 * command to finish it by hand, and the next run's `startAcceptanceBuilder` retries it.
 *
 * `docker ps` sees every builder container on the engine, but `buildx rm` knows only the builders
 * in this process's buildx store (`BUILDX_CONFIG`). For a builder it does not know, it removes the
 * container and its state volume, as `buildx rm` would.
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
  if (/no builder .* found/i.test(result.output)) {
    const container = await run(['rm', '--force', builderContainer(name)], DOCKER_CALL_TIMEOUT_MS);
    const volume = await run(
      ['volume', 'rm', '--force', `${builderContainer(name)}_state`],
      REMOVE_TIMEOUT_MS,
    );
    if (container.exitCode === 0 && volume.exitCode === 0) {
      console.log(
        `[build-cache] removed builder ${name}, which another buildx store holds: its container ` +
          'and its build cache',
      );
      return true;
    }
    console.warn(
      `[build-cache] could not remove the container or state volume of builder ${name}, which ` +
        `another buildx store holds. Run \`docker rm --force ${builderContainer(name)}\` and ` +
        `\`docker volume rm ${builderContainer(name)}_state\`:\n` +
        `${container.output.slice(-1000)}${volume.output.slice(-1000)}`,
    );
    return false;
  }
  console.warn(
    `[build-cache] could not remove builder ${name} (exit ${result.exitCode}); its build cache is ` +
      `still on disk. The next acceptance run removes it, or run \`docker buildx rm --force ${name}\`:\n` +
      result.output.slice(-2000),
  );
  return false;
}

/** The part of `process` the exit hook uses. */
export interface ExitTarget {
  once(event: 'exit', listener: () => void): unknown;
  off(event: 'exit', listener: () => void): unknown;
}

export type DetachedSpawn = (
  command: string,
  args: readonly string[],
  options: { detached: true; stdio: 'ignore' },
) => { unref(): void };

/**
 * Remove `name` when the process exits without `teardown()`, as on Ctrl-C, where vitest calls
 * `process.exit()` without closing. The `exit` handler must be synchronous, so it starts a detached
 * `docker buildx rm` that outlives this process. Returns the function that unregisters it.
 */
export function removeBuilderOnExit(
  name: string,
  spawnDetached: DetachedSpawn = spawn,
  target: ExitTarget = process,
): () => void {
  const onExit = (): void => {
    try {
      spawnDetached('docker', ['buildx', 'rm', '--force', name], {
        detached: true,
        stdio: 'ignore',
      }).unref();
    } catch {
      // The next run reaps the builder.
    }
  };
  target.once('exit', onExit);
  return () => {
    target.off('exit', onExit);
  };
}

export interface StartBuilderOptions {
  readonly run?: DockerRunner;
  readonly env?: NodeJS.ProcessEnv;
  readonly identity?: HostIdentity;
  readonly self?: BuilderOwner;
  readonly isAlive?: (pid: number) => boolean;
  readonly startedAt?: StartLookup;
}

/**
 * Create this run's builder and export it in `BUILDX_BUILDER`, after removing stale builders of
 * killed runs. Returns the builder name, or `undefined` when the Docker daemon is unreachable or
 * Buildx is missing: no image row can build then, and every other row runs as before.
 *
 * With the daemon up and Buildx present, a failed create throws: building on the default builder
 * instead would bring the leak back without a word. A failed `buildx ls` only skips the sweep — the
 * run still gets its own builder, and a later run reaps what this one could not see.
 */
export async function startAcceptanceBuilder(
  opts: StartBuilderOptions = {},
): Promise<string | undefined> {
  const run = opts.run ?? runDocker;
  const env = opts.env ?? process.env;
  const identity = opts.identity ?? resolveHostIdentity();
  const self = opts.self ?? selfOwner(hostTag(identity.identity));
  const name = acceptanceBuilderName(self);

  const info = await run(['info', '--format', '{{.ServerVersion}}'], DOCKER_CALL_TIMEOUT_MS);
  if (info.exitCode !== 0) {
    // A daemon that was only slow may answer later: the unresolvable name makes any build fail then.
    env[BUILDX_BUILDER_ENV] = UNRESOLVABLE_BUILDER;
    console.log(
      `[build-cache] the Docker daemon did not answer (exit ${info.exitCode}); no builder created, ` +
        `and ${BUILDX_BUILDER_ENV}=${UNRESOLVABLE_BUILDER} makes any image build fail`,
    );
    return undefined;
  }
  const version = await run(['buildx', 'version'], DOCKER_CALL_TIMEOUT_MS);
  if (version.exitCode !== 0) {
    console.log(
      `[build-cache] docker buildx is not available (exit ${version.exitCode}); no builder ` +
        'created, and no image row can build on this host',
    );
    return undefined;
  }

  console.log(`[build-cache] host tag ${self.host} from ${identity.source}`);
  const ls = await run(['buildx', 'ls', '--format', 'json'], DOCKER_CALL_TIMEOUT_MS);
  if (ls.exitCode === 0) {
    const sweep = await sweepAcceptanceBuilders(parseBuilderNames(ls.output), self, {
      isAlive: opts.isAlive,
      startedAt: opts.startedAt,
    });
    for (const stale of sweep.stale) {
      console.log(
        `[build-cache] removing builder ${stale}, left by a run that ended without teardown`,
      );
      await stopAcceptanceBuilder(stale, run);
    }
    for (const kept of sweep.kept) {
      console.log(`[build-cache] keeping builder ${kept.name}: ${kept.reason}`);
    }
  } else {
    console.warn(
      `[build-cache] docker buildx ls failed (exit ${ls.exitCode}); stale builders of killed runs ` +
        `are not removed this run:\n${ls.output.slice(-2000)}`,
    );
  }

  const create = await run(
    ['buildx', 'create', '--name', name, ...BUILDER_CREATE_ARGS],
    DOCKER_CALL_TIMEOUT_MS,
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

/** The container a `docker-container` builder runs in: its single node is `<name>0`. */
export function builderContainer(name: string): string {
  return `buildx_buildkit_${name}0`;
}

/** The available space in `df -Pk` output (its last line, fourth column), in GB. */
export function parseDfAvailableGb(output: string): number | undefined {
  const fields = output.trim().split('\n').at(-1)?.trim().split(/\s+/) ?? [];
  const kb = Number(fields[3]);
  return fields.length >= 6 && Number.isFinite(kb) ? Math.floor((kb * 1024) / 1e8) / 10 : undefined;
}

/** How many times {@link builderIsRunning} asks `docker ps`, and the pause between asks. */
export const PS_TRIES = 3;
export const PS_RETRY_MS = 5_000;

/** The longest {@link builderIsRunning} takes. */
export const IS_RUNNING_BOUND_MS = PS_TRIES * DOCKER_CALL_TIMEOUT_MS + (PS_TRIES - 1) * PS_RETRY_MS;

const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * True while the builder's container runs: from the file's turn until the file ends. A failed
 * `docker ps` is asked again, then throws naming it: it is no answer, never "not running".
 */
export async function builderIsRunning(
  name: string,
  run: DockerRunner = runDocker,
  sleep: (ms: number) => Promise<void> = delay,
): Promise<boolean> {
  let result: DockerResult | undefined;
  for (let attempt = 1; attempt <= PS_TRIES; attempt++) {
    if (attempt > 1) await sleep(PS_RETRY_MS);
    result = await run(
      ['ps', '-q', '--filter', `name=^${builderContainer(name)}$`, '--filter', 'status=running'],
      DOCKER_CALL_TIMEOUT_MS,
    );
    if (result.exitCode === 0) return result.output.trim() !== '';
  }
  throw new Error(
    `[build-cache] docker ps failed ${PS_TRIES} times asking whether builder ${name} runs ` +
      `(exit ${result?.exitCode}):\n${result?.output.slice(-2000) ?? ''}`,
  );
}

/**
 * Free space on the disk under the builder's cache, in GB. Boots the builder, which the file's first
 * build would do anyway, and reads `df` inside it, so it measures the disk the cache grows on.
 */
export async function builderDiskFreeGb(
  name: string,
  run: DockerRunner = runDocker,
): Promise<number> {
  const boot = await run(['buildx', 'inspect', '--bootstrap', name], REMOVE_TIMEOUT_MS);
  if (boot.exitCode !== 0) {
    throw new Error(`[build-cache] could not start builder ${name}:\n${boot.output.slice(-2000)}`);
  }
  const df = await run(
    ['exec', builderContainer(name), 'df', '-Pk', '/var/lib/buildkit'],
    DOCKER_CALL_TIMEOUT_MS,
  );
  const free = df.exitCode === 0 ? parseDfAvailableGb(df.output) : undefined;
  if (free === undefined) {
    throw new Error(
      `[build-cache] could not read the free disk in ${name}:\n${df.output.slice(-2000)}`,
    );
  }
  return free;
}

/**
 * This harness's builders whose container runs: runs inside an image-building file right now.
 * Throws when `docker ps` fails: an empty answer would read as "nobody is building".
 */
export async function runningAcceptanceBuilders(run: DockerRunner = runDocker): Promise<string[]> {
  const result = await run(
    [
      'ps',
      '--filter',
      `name=buildx_buildkit_${ACCEPTANCE_BUILDER_PREFIX}`,
      '--filter',
      'status=running',
      '--format',
      '{{.Names}}',
    ],
    DOCKER_CALL_TIMEOUT_MS,
  );
  if (result.exitCode !== 0) {
    throw new Error(
      `[build-cache] docker ps failed (exit ${result.exitCode}):\n${result.output.slice(-2000)}`,
    );
  }
  return result.output
    .split('\n')
    .map((line) => /^buildx_buildkit_(.+)0$/.exec(line.trim())?.[1])
    .filter((name): name is string => name !== undefined && parseBuilderOwner(name) !== undefined);
}

/** True when `a` started before `b`; the pid breaks a tie. */
function startedBefore(a: BuilderOwner, b: BuilderOwner): boolean {
  return a.start < b.start || (a.start === b.start && a.pid < b.pid);
}

export interface ReserveDiskOptions {
  readonly run?: DockerRunner;
  readonly freeGb?: (name: string) => Promise<number>;
  readonly running?: () => Promise<string[]>;
  /** Stops this run's builder; false when the stop failed. */
  readonly stop?: (name: string) => Promise<boolean>;
  /** Sorts the other runs' builders into stale and kept, by pid alone (see {@link SweepOptions}). */
  readonly sweep?: (names: readonly string[], self: BuilderOwner) => Promise<BuilderSweep>;
  /** Removes a stale builder; false when the removal failed. */
  readonly remove?: (name: string) => Promise<boolean>;
  readonly sleep?: (ms: number) => Promise<void>;
  /** Milliseconds on a clock that never steps; `performance.now()` by default. */
  readonly now?: () => number;
  readonly needGb?: number;
  readonly waitMs?: number;
  readonly pollMs?: number;
  /** False: one look, and throw at once while another run is inside an image file. */
  readonly wait?: boolean;
}

/** How much sooner than {@link DISK_POLL_MS} the oldest waiting run looks again. */
export const OLDEST_POLL_DIVISOR = 6;

/** Stands in for the holders when `docker ps` failed: the check cannot tell, so it waits. */
export const UNKNOWN_HOLDER = '(unknown: docker ps failed)';

/**
 * The longest {@link reserveDiskForImageFile} runs past {@link DISK_WAIT_MS}. Its deadline is set
 * before its first call and checked between steps, so the step under way finishes first. The
 * longest step looks, boots (a removal's timeout), reads the disk, looks again and stops (four
 * quick calls), removes one stale holder ({@link REMOVE_BOUND_MS}), and sleeps one poll. Its sweep
 * judges by pid alone and calls nothing.
 */
export const RESERVE_OVERRUN_MS =
  4 * DOCKER_CALL_TIMEOUT_MS + REMOVE_TIMEOUT_MS + REMOVE_BOUND_MS + DISK_POLL_MS;

/**
 * The longest {@link takeImageFileTurn} runs before its wait starts: it prunes a builder a dead
 * worker left running ({@link builderIsRunning}, the prune, the stop).
 */
export const TURN_START_BOUND_MS = IS_RUNNING_BOUND_MS + REMOVE_TIMEOUT_MS + DOCKER_CALL_TIMEOUT_MS;

/**
 * The timeout of the `beforeAll` that takes a file's turn (`reserveImageFile`): everything
 * {@link takeImageFileTurn} can take, so it always ends on its own, with its own message, before
 * the hook times out.
 */
export const IMAGE_FILE_HOOK_TIMEOUT_MS = TURN_START_BOUND_MS + DISK_WAIT_MS + RESERVE_OVERRUN_MS;

/**
 * The turn hook as an image file writes it, before every hook that builds. The backstop's message
 * and the unit test's turn guard both quote it, and a unit test feeds it to the guard.
 */
export const TURN_HOOK =
  'beforeAll(async () => { if (!skip) await reserveImageFile(); }, IMAGE_FILE_HOOK_TIMEOUT_MS)';

/**
 * Before a file's image builds: one image file at a time per Docker engine, and the disk must hold
 * it. A no-op for a builder this harness did not name. Call it through {@link takeImageFileTurn}.
 *
 * While another run's builder runs, that run is inside an image file, so this one waits, up to
 * {@link DISK_WAIT_MS}, with its own builder stopped so it never blocks the others. One BuildKit
 * at a time keeps the Docker VM's memory to one file's builder (the e2e row's peaked at 2.4 GiB of
 * a 4.8 GiB VM, beside its 13-container stack). Alone, it needs {@link IMAGE_FILE_NEED_GB} free.
 * Short of it, it stops its builder and looks again every {@link DISK_POLL_MS} until the deadline,
 * then throws with the shortfall: runners that share one host disk each have their own engine, so
 * another runner's file can hold the disk and then free it. With `wait: false` it looks once and
 * throws while another run holds the engine or the disk is short.
 *
 * Reading the disk starts this run's builder, and the running builders are listed again after
 * that: of two runs that reach the check together, the later one always sees the earlier. Two
 * that see each other both wait, and the oldest looks again sooner, so it goes first.
 *
 * Every look sorts the holders by pid: a holder of this host whose process is gone is removed, and
 * the check looks again at once. A failed `docker ps` counts as a holder, {@link UNKNOWN_HOLDER}:
 * the check waits rather than guess.
 */
export async function reserveDiskForImageFile(
  builder: string,
  opts: ReserveDiskOptions = {},
): Promise<void> {
  const self = parseBuilderOwner(builder);
  if (self === undefined) return;
  const now = opts.now ?? (() => performance.now());
  const waitMs = opts.waitMs ?? DISK_WAIT_MS;
  const deadline = now() + waitMs;
  const run = opts.run ?? runDocker;
  const freeGb = opts.freeGb ?? ((name: string) => builderDiskFreeGb(name, run));
  const running = opts.running ?? (() => runningAcceptanceBuilders(run));
  const stop =
    opts.stop ??
    (async (name: string) => {
      const result = await run(['buildx', 'stop', name], DOCKER_CALL_TIMEOUT_MS);
      if (result.exitCode === 0) return true;
      console.warn(
        `[build-cache] could not stop builder ${name} (exit ${result.exitCode}); it holds the ` +
          `engine until a later stop:\n${result.output.slice(-2000)}`,
      );
      return false;
    });
  const sweep =
    opts.sweep ?? ((names, owner) => sweepAcceptanceBuilders(names, owner, { compareStart: false }));
  const remove = opts.remove ?? ((name: string) => stopAcceptanceBuilder(name, run));
  const sleep = opts.sleep ?? delay;
  const need = opts.needGb ?? IMAGE_FILE_NEED_GB;
  const pollMs = opts.pollMs ?? DISK_POLL_MS;
  const wait = opts.wait ?? true;
  const reported = new Set<string>();
  const look = async (): Promise<string[]> => {
    try {
      return (await running()).filter(
        (name) => name !== builder && parseBuilderOwner(name) !== undefined,
      );
    } catch (error) {
      console.warn(error instanceof Error ? error.message : String(error));
      return [UNKNOWN_HOLDER];
    }
  };
  let holding = false;
  let others: string[] = [];
  let shortGb: number | undefined;
  let toldShort = false;
  const shortfall = (free: number) =>
    new Error(
      `[build-cache] need ${need} GB free on the Docker disk, have ${free} GB. Free space ` +
        'first: `docker buildx ls` lists builders left by other runs, and `docker system df` ' +
        "shows what the images and the default builder's cache hold.",
    );
  for (let first = true; ; first = false) {
    if (!first && now() >= deadline) {
      if (shortGb !== undefined) throw shortfall(shortGb);
      throw new Error(
        `[build-cache] waited ${Math.round(waitMs / 60_000)} min for the image file of ` +
          `${others.join(', ')}; one image file builds at a time per Docker engine. If that run ` +
          'is gone, `docker buildx rm --force <name>` frees the engine.',
      );
    }
    others = await look();
    shortGb = undefined;
    if (others.length === 0) {
      const free = await freeGb(builder);
      holding = true;
      others = await look();
      if (others.length === 0) {
        if (free >= need) {
          console.log(
            `[build-cache] ${free} GB free on the Docker disk; an image file needs ${need} GB`,
          );
          return;
        }
        // Reading the disk started the builder; a run that waits or gives up must not block the
        // others.
        await stop(builder);
        holding = false;
        if (!wait || now() >= deadline) throw shortfall(free);
        if (!toldShort)
          console.log(
            `[build-cache] need ${need} GB free on the Docker disk, have ${free} GB; looking ` +
              `again every ${pollMs / 1000} s until ${Math.round(waitMs / 60_000)} min have passed`,
          );
        toldShort = true;
        shortGb = free;
        await sleep(pollMs);
        continue;
      }
    }
    // Waiting, or giving up: this run's builder must not block the others. A failed stop is
    // tried again at the next look.
    if (holding) holding = !(await stop(builder));
    const { stale, kept } = await sweep(
      others.filter((name) => name !== UNKNOWN_HOLDER),
      self,
    );
    const gone = stale[0];
    if (gone !== undefined) {
      // One per step, so a step stays within RESERVE_OVERRUN_MS.
      console.log(`[build-cache] ${gone} holds the engine for a run that is gone; removing it`);
      if (await remove(gone)) continue;
    }
    for (const { name, reason } of kept) {
      if (reported.has(name)) continue;
      reported.add(name);
      console.log(`[build-cache] ${name} holds the engine: ${reason}`);
    }
    if (!wait) {
      throw new Error(
        `[build-cache] ${others.join(', ')} is inside an image file, and this file took no turn: ` +
          `give it \`${TURN_HOOK}\` before every hook that builds. One image file builds at a ` +
          'time per Docker engine.',
      );
    }
    const oldest = others.every((name) => {
      const owner = parseBuilderOwner(name);
      return owner === undefined || startedBefore(self, owner);
    });
    console.log(
      `[build-cache] waiting for the image file of ${others.join(', ')}: one image file at a ` +
        'time per Docker engine',
    );
    await sleep(oldest ? pollMs / OLDEST_POLL_DIVISOR : pollMs);
  }
}

const TURN = Symbol.for('gco-acceptance.image-file-turn');

/** Where this process records the builder whose image-file turn it holds: one per process. */
type TurnRecord = Record<typeof TURN, string | undefined>;

/**
 * The builder whose image-file turn this process holds, if any. On `globalThis`, so every copy of
 * this module in the worker sees the same turn.
 */
export function heldTurn(): string | undefined {
  return (globalThis as unknown as TurnRecord)[TURN];
}

/** Ends this process's turn: the file's builder was pruned and stopped. */
export function releaseTurn(): void {
  (globalThis as unknown as TurnRecord)[TURN] = undefined;
}

/**
 * Take this file's turn on the Docker engine, and record it: while it is held, the file's builds
 * ask Docker nothing about the turn (`composeBuildEnv`), so a `docker ps` that fails mid-file
 * cannot fail a build or stop the builder under it. The file's end releases it.
 *
 * Within a run one file runs at a time, so this run's builder running here means a worker died
 * inside an image file, before its end could prune: that builder is pruned and stopped first, so
 * the disk check counts the space the dead file took.
 */
export async function takeImageFileTurn(
  builder: string,
  opts: ReserveDiskOptions = {},
): Promise<void> {
  const run = opts.run ?? runDocker;
  if (await pruneAcceptanceBuilder(builder, run, opts.sleep)) {
    console.log(
      `[build-cache] builder ${builder} was still running from a file that never ended; pruned ` +
        'it before this file takes its turn',
    );
  }
  await reserveDiskForImageFile(builder, opts);
  recordTurn(builder);
}

function recordTurn(builder: string): void {
  (globalThis as unknown as TurnRecord)[TURN] = builder;
}

/**
 * Empty the run's builder between two builds of one file, for a layer no later build of the file
 * reads: the daemon's store already holds the image it was built for (`default-load`). The container
 * keeps running, so the file keeps its turn. Only ever a builder this harness named, as
 * {@link pruneAcceptanceBuilder}. A prune that fails is logged, not thrown: it costs disk, no check.
 */
export async function emptyAcceptanceBuilder(
  name: string | undefined,
  when: string,
  run: DockerRunner = runDocker,
): Promise<void> {
  if (name === undefined || parseBuilderOwner(name) === undefined) return;
  const prune = await run(
    ['buildx', 'prune', '--builder', name, '--all', '--force'],
    REMOVE_TIMEOUT_MS,
  );
  const total = /Total:\s*(\S+)/.exec(prune.output)?.[1];
  if (prune.exitCode === 0)
    console.log(`[build-cache] pruned builder ${name} ${when}: ${total ?? '?'}`);
  else
    console.warn(
      `[build-cache] could not prune builder ${name} (exit ${prune.exitCode}):\n${prune.output.slice(-2000)}`,
    );
}

/**
 * When a file ends: empty the run's builder and stop its container, so the next file starts with
 * no cache and the running containers name the runs inside an image file. A no-op for a builder
 * this harness did not name, and while the container is not running (the file built nothing).
 * Only ever `--builder <this run's builder>`: never the default builder or another run's. True when
 * it pruned.
 */
export async function pruneAcceptanceBuilder(
  name: string | undefined,
  run: DockerRunner = runDocker,
  sleep: (ms: number) => Promise<void> = delay,
): Promise<boolean> {
  if (name === undefined || parseBuilderOwner(name) === undefined) return false;
  if (!(await builderIsRunning(name, run, sleep))) return false;
  await emptyAcceptanceBuilder(name, 'after the file', run);
  const stop = await run(['buildx', 'stop', name], DOCKER_CALL_TIMEOUT_MS);
  if (stop.exitCode !== 0) {
    console.warn(
      `[build-cache] could not stop builder ${name} (exit ${stop.exitCode}):\n${stop.output.slice(-2000)}`,
    );
  }
  return true;
}
