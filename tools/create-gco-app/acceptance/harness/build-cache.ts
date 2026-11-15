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
 * After each build, BuildKit's own garbage collector trims the builder to {@link BUILDER_MAX_USED_MB},
 * and toward its reserve once the disk has less than {@link BUILDER_MIN_FREE_MB} free. Both limits
 * sit above a row's working set: a row rebuilds its images from layers it built minutes before, and
 * a cap or floor below that set evicted the e2e row's own `pnpm install` layer, whose rerun then ran
 * the 4.8 GB Docker VM out of memory. GC never runs mid-build, so the builder can pass the cap
 * between two collections.
 *
 * The name is `gco-acceptance-<host>-<pid>-<start>`: a tag of the pid namespace (see
 * {@link hostIdentity}), the pid and the process start time in epoch seconds. A run killed before
 * `teardown()` and its exit hook leaves its builder behind; the next run in the same pid namespace
 * removes every such builder whose process is gone or whose pid now belongs to a process started
 * at another time. It keeps, and logs, a live run's builder, another namespace's, and one whose
 * process start `ps` cannot read: a wrong keep leaks until a later run, a wrong removal breaks a
 * live run.
 *
 * Cost: each run starts cold. Base images are pulled into the builder, which ignores the daemon's
 * image store and its `registry-mirrors`; a mirror goes in `$BUILDX_CONFIG/buildkitd.default.toml`.
 *
 * A leaf module: it imports nothing from the harness barrel.
 */

import { execFile, execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, readlinkSync } from 'node:fs';
import { hostname } from 'node:os';

/** Every builder this harness creates starts with this prefix. */
export const ACCEPTANCE_BUILDER_PREFIX = 'gco-acceptance-';

/** The Buildx variable that selects the builder for `docker build`, bake and `docker compose build`. */
export const BUILDX_BUILDER_ENV = 'BUILDX_BUILDER';

/**
 * The most cache the run's builder keeps between builds, in MB: above the ~14 GB the e2e row builds,
 * so a row keeps its own layers, and low enough that one run never takes the VM's whole disk.
 */
export const BUILDER_MAX_USED_MB = 20_000;

/**
 * Below this much free disk, GC trims toward the reserve, in MB. It counts every session's data on
 * the Docker disk, so BuildKit's 16 GB default trimmed this run's working set whenever other
 * sessions' cache filled the VM; 5 GB trims only when the disk is close to full.
 */
export const BUILDER_MIN_FREE_MB = 5_000;

/** What GC never trims below, in MB. */
export const BUILDER_RESERVED_MB = 1_000;

/** The `buildx create` arguments after `--name <name>`. */
export const BUILDER_CREATE_ARGS: readonly string[] = [
  '--driver',
  'docker-container',
  '--driver-opt',
  'default-load=true',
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

/** Runs `<file> <args>`; never rejects. */
function runFile(file: string, args: readonly string[], timeoutMs: number): Promise<DockerResult> {
  return new Promise((resolve) => {
    execFile(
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

/**
 * Sort this harness's builders into stale and kept, relative to `self`. A builder named exactly
 * `self` is stale: this process has not created its builder yet, so that one is a leftover.
 */
export async function sweepAcceptanceBuilders(
  names: readonly string[],
  self: BuilderOwner,
  isAlive: (pid: number) => boolean = processIsAlive,
  startedAt: StartLookup = processStartedAt,
): Promise<BuilderSweep> {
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
    const start = await startedAt(owner.pid);
    if (start === 'unknown') kept.push({ name, reason: KEPT_UNREADABLE });
    else if (start === 'gone' || Math.abs(start - owner.start) > START_TOLERANCE_S)
      stale.push(name);
    else kept.push({ name, reason: KEPT_LIVE });
  }
  return { stale, kept };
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

  const info = await run(['info', '--format', '{{.ServerVersion}}'], 60_000);
  if (info.exitCode !== 0) {
    console.log(
      `[build-cache] the Docker daemon is not reachable (exit ${info.exitCode}); no builder ` +
        'created, and no image row can build on this host',
    );
    return undefined;
  }
  const version = await run(['buildx', 'version'], 60_000);
  if (version.exitCode !== 0) {
    console.log(
      `[build-cache] docker buildx is not available (exit ${version.exitCode}); no builder ` +
        'created, and no image row can build on this host',
    );
    return undefined;
  }

  console.log(`[build-cache] host tag ${self.host} from ${identity.source}`);
  const ls = await run(['buildx', 'ls', '--format', 'json'], 60_000);
  if (ls.exitCode === 0) {
    const sweep = await sweepAcceptanceBuilders(
      parseBuilderNames(ls.output),
      self,
      opts.isAlive,
      opts.startedAt,
    );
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

  const create = await run(['buildx', 'create', '--name', name, ...BUILDER_CREATE_ARGS], 60_000);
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
