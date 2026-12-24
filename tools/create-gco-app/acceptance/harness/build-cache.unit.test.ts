import { spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { parse as parseToml } from 'smol-toml';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  BUILDER_CREATE_ARGS,
  BUILDKITD_CONFIG_PATH,
  START_TOLERANCE_S,
  BUILDX_BUILDER_ENV,
  DISK_POLL_MS,
  DISK_WAIT_MS,
  DOCKER_CALL_TIMEOUT_MS,
  IMAGE_FILE_HOOK_TIMEOUT_MS,
  E2E_IMAGE_FILE_NEED_GB,
  IMAGE_FILE_NEED_GB,
  IS_RUNNING_BOUND_MS,
  KEPT_PID_LIVE,
  PS_RETRY_MS,
  PS_TRIES,
  REMOVE_BOUND_MS,
  TURN_HOOK,
  TURN_START_BOUND_MS,
  heldTurn,
  releaseTurn,
  takeImageFileTurn,
  OLDEST_POLL_DIVISOR,
  RESERVE_OVERRUN_MS,
  UNKNOWN_HOLDER,
  KEPT_LIVE,
  REMOVE_TIMEOUT_MS,
  UNRESOLVABLE_BUILDER,
  builderContainer,
  builderDiskFreeGb,
  builderIsRunning,
  parseDfAvailableGb,
  pruneAcceptanceBuilder,
  reserveDiskForImageFile,
  runningAcceptanceBuilders,
  KEPT_OTHER_HOST,
  KEPT_UNREADABLE,
  acceptanceBuilderName,
  defaultIdentitySources,
  hostIdentity,
  hostTag,
  makeProcessStartedAt,
  parseBuilderNames,
  parseBuilderOwner,
  parseEtime,
  processIsAlive,
  processStartedAt,
  readEtcMachineId,
  readPidNamespace,
  readPlatformUuid,
  removeBuilderOnExit,
  resolveHostIdentity,
  selfOwner,
  startAcceptanceBuilder,
  stopAcceptanceBuilder,
  sweepAcceptanceBuilders,
  type BuilderOwner,
  type BuilderSweep,
  type DetachedSpawn,
  type DockerResult,
  type HostIdentity,
  runFile,
} from './build-cache.js';

/** A `docker` stand-in that records every call and answers from `answer`. */
function fakeDocker(
  answer: (args: readonly string[]) => DockerResult = () => ({ exitCode: 0, output: '' }),
) {
  const calls: string[][] = [];
  const timeouts: number[] = [];
  const run = vi.fn((args: readonly string[], timeoutMs: number) => {
    calls.push([...args]);
    timeouts.push(timeoutMs);
    return Promise.resolve(answer(args));
  });
  return { calls, timeouts, run };
}

const OK: DockerResult = { exitCode: 0, output: '' };

/** Answers `buildx ls` with `names`, and every other call from `rest`. */
const withBuilders =
  (names: readonly string[], rest: (args: readonly string[]) => DockerResult = () => OK) =>
  (args: readonly string[]): DockerResult =>
    args[1] === 'ls' ? { exitCode: 0, output: names.map(lsLine).join('\n') } : rest(args);

const lsLine = (name: string): string =>
  JSON.stringify({ Name: name, Driver: 'docker-container', Nodes: [{ Name: `${name}0` }] });

const SELF: BuilderOwner = { host: 'aaaaaa', pid: 33, start: 1_000 };
const SELF_NAME = 'gco-acceptance-aaaaaa-33-1000';
const IDENTITY: HostIdentity = { identity: 'm1|', source: 'IOPlatformUUID' };

const quiet = () => {
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  return vi.spyOn(console, 'warn').mockImplementation(() => undefined);
};

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe('parseBuilderNames', () => {
  it('reads builder names and never a node name', () => {
    const output = [lsLine('gco-acceptance-aaaaaa-1-2'), lsLine('default'), ''].join('\n');
    expect(parseBuilderNames(output)).toEqual(['gco-acceptance-aaaaaa-1-2', 'default']);
  });
});

describe('builder names', () => {
  it('carry host, pid and start time, and read back from the name alone', () => {
    expect(acceptanceBuilderName(SELF)).toBe(SELF_NAME);
    expect(parseBuilderOwner(SELF_NAME)).toEqual(SELF);
    for (const other of ['default', 'gco-acceptance-42', 'my-gco-acceptance-aaaaaa-1-2']) {
      expect(parseBuilderOwner(other)).toBeUndefined();
    }
  });

  it('tag the identity with six hex characters', () => {
    expect(hostTag('box-606.example')).toMatch(/^[0-9a-f]{6}$/);
    expect(hostTag('box-606.example')).toBe(hostTag('box-606.example'));
    expect(hostTag('box-606.example')).not.toBe(hostTag('box-607.example'));
  });

  it('scope pids by machine and pid namespace, with the hostname only as a fallback', () => {
    const sources = (machineId?: string, pidNamespace?: string, host = 'laptop') => ({
      machineId: () => (machineId === undefined ? undefined : { value: machineId, source: 'x' }),
      pidNamespace: () => pidNamespace,
      hostname: () => host,
    });
    // A renamed host keeps its identity; a container on the same machine gets its own.
    expect(hostIdentity(sources('m1', 'pid:[1]', 'a'))).toBe(
      hostIdentity(sources('m1', 'pid:[1]', 'b')),
    );
    expect(hostIdentity(sources('m1', 'pid:[1]'))).not.toBe(hostIdentity(sources('m1', 'pid:[2]')));
    // Two machines sharing a remote daemon: same initial-namespace inode, different machines.
    expect(hostIdentity(sources('m1', 'pid:[1]'))).not.toBe(hostIdentity(sources('m2', 'pid:[1]')));
    expect(hostIdentity(sources(undefined, undefined, 'laptop'))).toBe('laptop|');
    expect(resolveHostIdentity(sources(undefined, undefined)).source).toBe(
      'hostname (no machine id)',
    );
    expect(resolveHostIdentity(sources('m1', 'pid:[4026531836]')).source).toBe(
      'x and pid:[4026531836]',
    );
  });
});

describe('identity readers', () => {
  const ID = '0123456789abcdef0123456789abcdef';

  it('reads /etc/machine-id, and counts an empty or uninitialized one as missing', () => {
    const read = vi.fn<(path: string) => string>(() => `${ID}\n`);
    expect(readEtcMachineId(read)).toBe(ID);
    expect(read).toHaveBeenCalledWith('/etc/machine-id');
    for (const content of ['', '  \n', 'uninitialized\n', ID.toUpperCase(), `${ID}0`]) {
      expect(readEtcMachineId(() => content)).toBeUndefined();
    }
    expect(
      readEtcMachineId(() => {
        throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
      }),
    ).toBeUndefined();
  });

  it('reads IOPlatformUUID from ioreg output, and nothing without ioreg', () => {
    const ioreg = [
      '+-o J316sAP  <class IOPlatformExpertDevice, id 0x100000202>',
      '    "IOPlatformSerialNumber" = "XYZ"',
      '    "IOPlatformUUID" = "9F3A2B1C-0D4E-4F5A-8B6C-7D8E9F0A1B2C"',
    ].join('\n');
    expect(readPlatformUuid(() => ioreg)).toBe('9F3A2B1C-0D4E-4F5A-8B6C-7D8E9F0A1B2C');
    expect(
      readPlatformUuid(() => {
        throw new Error('spawnSync ioreg ENOENT');
      }),
    ).toBeUndefined();
  });

  it('reads the pid namespace from /proc/self/ns/pid', () => {
    const readlink = vi.fn<(path: string) => string>(() => 'pid:[4026531836]');
    expect(readPidNamespace(readlink)).toBe('pid:[4026531836]');
    expect(readlink).toHaveBeenCalledWith('/proc/self/ns/pid');
  });

  it('reads the real sources of this OS: a UUID on macOS, a pid namespace on Linux', () => {
    const onDarwin = process.platform === 'darwin';
    const machine = defaultIdentitySources.machineId();
    // On Linux the default reader must return /etc/machine-id whenever the host has a valid one.
    const etc = readEtcMachineId();
    expect(machine?.source).toBe(
      onDarwin ? 'IOPlatformUUID' : etc === undefined ? undefined : '/etc/machine-id',
    );
    expect(machine?.value ?? '').toMatch(
      onDarwin ? /^[0-9A-F]{8}(-[0-9A-F]{4}){3}-[0-9A-F]{12}$/ : new RegExp(`^${etc ?? ''}$`),
    );
    expect(defaultIdentitySources.pidNamespace() ?? '').toMatch(onDarwin ? /^$/ : /^pid:\[\d+\]$/);
  });
});

describe('process identity', () => {
  it('parses every ps etime form', () => {
    expect(parseEtime('  00:07\n')).toBe(7);
    expect(parseEtime('02:03:04')).toBe(2 * 3600 + 3 * 60 + 4);
    expect(parseEtime('1-00:00:10')).toBe(86_400 + 10);
    expect(parseEtime('')).toBeUndefined();
  });

  it('counts EPERM as alive and ESRCH as gone', () => {
    const throwing = (code: string) => () => {
      throw Object.assign(new Error(code), { code });
    };
    expect(processIsAlive(1, () => true)).toBe(true);
    expect(processIsAlive(1, throwing('EPERM'))).toBe(true);
    expect(processIsAlive(1, throwing('ESRCH'))).toBe(false);
  });

  it("reads this process's start time from the real ps, and a dead pid as gone", async () => {
    const started = await processStartedAt(process.pid);
    expect(typeof started).toBe('number');
    expect(Math.abs(Number(started) - selfOwner('aaaaaa').start)).toBeLessThanOrEqual(3);
    const exited = spawnSync('true');
    expect(await processStartedAt(exited.pid ?? 0)).toBe('gone');
  });

  it('tells a missing process from a ps that cannot answer', async () => {
    const ps = (exitCode: number, output: string) =>
      makeProcessStartedAt(() => Promise.resolve({ exitCode, output }));
    expect(await ps(1, '')(5)).toBe('gone');
    expect(await ps(1, 'ps: unrecognized option: p\nBusyBox v1.37.0')(5)).toBe('unknown');
    expect(await ps(127, 'ps: not found')(5)).toBe('unknown');
    expect(await ps(0, 'garbage')(5)).toBe('unknown');
    const now = Math.round(Date.now() / 1000);
    expect(Math.abs(Number(await ps(0, '  01:00\n')(5)) - (now - 60))).toBeLessThanOrEqual(1);
  });

  it('dates this process from its start, not from now', () => {
    vi.spyOn(process, 'uptime').mockReturnValue(1_000);
    const expected = Date.now() / 1000 - 1_000;
    expect(Math.abs(selfOwner('aaaaaa').start - expected)).toBeLessThanOrEqual(1);
  });
});

describe('sweepAcceptanceBuilders', () => {
  it("removes this host's builders of dead or replaced processes and keeps the rest", async () => {
    const isAlive = vi.fn((pid: number) => pid !== 8);
    const starts: Partial<Record<number, number | 'gone' | 'unknown'>> = {
      7: 501,
      9: 900,
      10: 'gone',
      11: 'unknown',
      12: 500 + START_TOLERANCE_S,
      13: 500 + START_TOLERANCE_S + 1,
    };
    const sweep = await sweepAcceptanceBuilders(
      [
        'default',
        'gco-acceptance-42',
        'gco-acceptance-aaaaaa-7-500', // live, same start: another run
        'gco-acceptance-aaaaaa-8-500', // dead
        'gco-acceptance-aaaaaa-9-500', // pid reused by a process started later
        'gco-acceptance-aaaaaa-10-500', // gone by the time ps looked
        'gco-acceptance-aaaaaa-11-500', // ps cannot answer: keep, never reap on an unreadable start
        'gco-acceptance-aaaaaa-12-500', // start read back at the tolerance's edge: same process
        'gco-acceptance-aaaaaa-13-500', // one second past it: a reused pid
        'gco-acceptance-bbbbbb-8-500', // another host: its pids mean nothing here
        SELF_NAME, // a leftover with this run's own name
      ],
      SELF,
      { isAlive, startedAt: (pid) => Promise.resolve(starts[pid] ?? 'gone') },
    );
    expect(sweep.stale).toEqual([
      'gco-acceptance-aaaaaa-8-500',
      'gco-acceptance-aaaaaa-9-500',
      'gco-acceptance-aaaaaa-10-500',
      'gco-acceptance-aaaaaa-13-500',
      SELF_NAME,
    ]);
    expect(sweep.kept).toEqual([
      { name: 'gco-acceptance-aaaaaa-7-500', reason: KEPT_LIVE },
      { name: 'gco-acceptance-aaaaaa-11-500', reason: KEPT_UNREADABLE },
      { name: 'gco-acceptance-aaaaaa-12-500', reason: KEPT_LIVE },
      { name: 'gco-acceptance-bbbbbb-8-500', reason: KEPT_OTHER_HOST },
    ]);
    expect(START_TOLERANCE_S).toBe(60);
    expect(isAlive).not.toHaveBeenCalledWith(33);
  });

  it('during a wait, judges by the pid alone: a clock step cannot make a live run look replaced', async () => {
    const startedAt = vi.fn(() => Promise.resolve(1));
    const sweep = await sweepAcceptanceBuilders(
      ['gco-acceptance-aaaaaa-7-500', 'gco-acceptance-aaaaaa-8-500', 'gco-acceptance-bbbbbb-7-500'],
      SELF,
      { isAlive: (pid) => pid === 7, startedAt, compareStart: false },
    );
    expect(sweep.stale).toEqual(['gco-acceptance-aaaaaa-8-500']);
    expect(sweep.kept).toEqual([
      { name: 'gco-acceptance-aaaaaa-7-500', reason: KEPT_PID_LIVE },
      { name: 'gco-acceptance-bbbbbb-7-500', reason: KEPT_OTHER_HOST },
    ]);
    expect(startedAt).not.toHaveBeenCalled();
  });
});

describe('startAcceptanceBuilder', () => {
  it('creates a loading, GC-capped docker-container builder and exports it', async () => {
    quiet();
    const env: NodeJS.ProcessEnv = {};
    const docker = fakeDocker(withBuilders(['default']));
    const name = await startAcceptanceBuilder({
      run: docker.run,
      env,
      self: SELF,
      identity: IDENTITY,
    });
    expect(name).toBe(SELF_NAME);
    expect(env[BUILDX_BUILDER_ENV]).toBe(name);
    expect(docker.calls).toEqual([
      ['info', '--format', '{{.ServerVersion}}'],
      ['buildx', 'version'],
      ['buildx', 'ls', '--format', 'json'],
      ['buildx', 'create', '--name', SELF_NAME, ...BUILDER_CREATE_ARGS],
    ]);
    expect(BUILDER_CREATE_ARGS).toEqual([
      '--driver',
      'docker-container',
      // Without it a plain `docker build` leaves its image in the builder only.
      '--driver-opt',
      'default-load=true',
      // Without it the builder pulls base images from Docker Hub's blob CDN (gco-devkit#1297).
      '--buildkitd-config',
      BUILDKITD_CONFIG_PATH,
      '--buildkitd-flags',
      '--allow-insecure-entitlement=network.host --oci-worker-gc --oci-worker-gc-keepstorage=1000,0,30000',
    ]);
  });

  it('reads its config from an absolute path whose TOML maps docker.io to mirror.gcr.io', () => {
    // buildx resolves a relative path against its own cwd, so the path is absolute.
    expect(isAbsolute(BUILDKITD_CONFIG_PATH)).toBe(true);
    const config = parseToml(readFileSync(BUILDKITD_CONFIG_PATH, 'utf8'));
    // BuildKit appends registry-1.docker.io after these, so a mirror miss falls back to Docker Hub.
    expect(config).toEqual({ registry: { 'docker.io': { mirrors: ['mirror.gcr.io'] } } });
  });

  it('exports the builder in process.env, which the worker forks inherit', async () => {
    quiet();
    vi.stubEnv(BUILDX_BUILDER_ENV, 'default');
    const docker = fakeDocker(withBuilders([]));
    const name = await startAcceptanceBuilder({ run: docker.run, self: SELF, identity: IDENTITY });
    expect(process.env[BUILDX_BUILDER_ENV]).toBe(name);
  });

  it('caps and removes only its own builder, and never prunes', async () => {
    quiet();
    const docker = fakeDocker(withBuilders(['default', 'gco-acceptance-aaaaaa-8-500']));
    const name = await startAcceptanceBuilder({
      run: docker.run,
      env: {},
      self: SELF,
      identity: IDENTITY,
      isAlive: () => false,
    });
    await stopAcceptanceBuilder(name ?? '', docker.run);
    expect(docker.calls.flat()).not.toContain('prune');
    expect(docker.calls.flat()).not.toContain('default');
    // The GC cap rides only on the create of this run's builder; removal reaches only harness builders.
    const gcCalls = docker.calls.filter((c) => c.some((a) => a.includes('--oci-worker-gc')));
    expect(gcCalls.map((c) => c.slice(0, 4))).toEqual([['buildx', 'create', '--name', SELF_NAME]]);
    expect(docker.calls.filter((c) => c[1] === 'rm').map((c) => c[3])).toEqual([
      'gco-acceptance-aaaaaa-8-500',
      SELF_NAME,
    ]);
  });

  it("removes a stale builder with the run's own name before creating it", async () => {
    quiet();
    const docker = fakeDocker(withBuilders([SELF_NAME]));
    await startAcceptanceBuilder({ run: docker.run, env: {}, self: SELF, identity: IDENTITY });
    const rm = docker.calls.findIndex((c) => c[1] === 'rm' && c[3] === SELF_NAME);
    const create = docker.calls.findIndex((c) => c[1] === 'create');
    expect(rm).toBeGreaterThan(-1);
    expect(rm).toBeLessThan(create);
  });

  it('creates nothing when the daemon is unreachable, even where create would fail', async () => {
    quiet();
    const env: NodeJS.ProcessEnv = {};
    // What a CLI with no daemon answers: `info` fails, `ls` exits 0, `create` exits 1.
    const docker = fakeDocker((args) =>
      args[0] === 'info' || args[1] === 'create'
        ? { exitCode: 1, output: 'Cannot connect to the Docker daemon' }
        : OK,
    );
    await expect(
      startAcceptanceBuilder({ run: docker.run, env, self: SELF, identity: IDENTITY }),
    ).resolves.toBeUndefined();
    // A daemon that was only slow may answer later: any build must then fail, not use the default.
    expect(env[BUILDX_BUILDER_ENV]).toBe(UNRESOLVABLE_BUILDER);
    expect(parseBuilderOwner(UNRESOLVABLE_BUILDER)).toBeUndefined();
    expect(docker.calls).toEqual([['info', '--format', '{{.ServerVersion}}']]);
  });

  it('creates nothing when Buildx is missing', async () => {
    quiet();
    const env: NodeJS.ProcessEnv = {};
    const docker = fakeDocker((args) =>
      args[0] === 'buildx' ? { exitCode: 1, output: "'buildx' is not a docker command" } : OK,
    );
    expect(
      await startAcceptanceBuilder({ run: docker.run, env, self: SELF, identity: IDENTITY }),
    ).toBeUndefined();
    expect(env[BUILDX_BUILDER_ENV]).toBeUndefined();
    expect(docker.calls.map((c) => c[1])).toEqual(['--format', 'version']);
  });

  it('still creates its own builder, without a sweep, when buildx ls fails', async () => {
    const warn = quiet();
    const env: NodeJS.ProcessEnv = {};
    const docker = fakeDocker((args) =>
      args[1] === 'ls' ? { exitCode: 1, output: 'unknown flag: --format' } : OK,
    );
    expect(
      await startAcceptanceBuilder({ run: docker.run, env, self: SELF, identity: IDENTITY }),
    ).toBe(SELF_NAME);
    expect(env[BUILDX_BUILDER_ENV]).toBe(SELF_NAME);
    expect(docker.calls.some((c) => c[1] === 'rm')).toBe(false);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('buildx ls failed'));
  });

  it('throws rather than fall back to the default builder when create fails', async () => {
    quiet();
    const env: NodeJS.ProcessEnv = {};
    const docker = fakeDocker(
      withBuilders([], (args) => (args[1] === 'create' ? { exitCode: 1, output: 'boom' } : OK)),
    );
    await expect(
      startAcceptanceBuilder({ run: docker.run, env, self: SELF, identity: IDENTITY }),
    ).rejects.toThrow('could not create');
    expect(env[BUILDX_BUILDER_ENV]).toBeUndefined();
  });

  it('logs where its host tag came from and why it keeps a builder', async () => {
    quiet();
    const log = vi.mocked(console.log);
    const docker = fakeDocker(withBuilders(['gco-acceptance-bbbbbb-8-500']));
    await startAcceptanceBuilder({ run: docker.run, env: {}, identity: IDENTITY });
    const lines = log.mock.calls.map((c) => String(c[0]));
    expect(lines).toContain(`[build-cache] host tag ${hostTag('m1|')} from IOPlatformUUID`);
    expect(lines).toContain(
      `[build-cache] keeping builder gco-acceptance-bbbbbb-8-500: ${KEPT_OTHER_HOST}`,
    );
  });

  it('gives quick calls a minute and removal five', async () => {
    quiet();
    const docker = fakeDocker(withBuilders(['gco-acceptance-aaaaaa-8-500']));
    await startAcceptanceBuilder({
      run: docker.run,
      env: {},
      self: SELF,
      identity: IDENTITY,
      isAlive: () => false,
    });
    expect(DOCKER_CALL_TIMEOUT_MS).toBe(60_000);
    expect(REMOVE_TIMEOUT_MS).toBe(5 * 60_000);
    expect(docker.calls.map((c, i) => `${c[0]} ${c[1]}:${docker.timeouts[i]}`)).toEqual([
      'info --format:60000',
      'buildx version:60000',
      'buildx ls:60000',
      'buildx rm:300000',
      'buildx create:60000',
    ]);
  });
});

describe('the Docker disk check', () => {
  const OLDER = 'gco-acceptance-aaaaaa-7-900';
  const YOUNGER = 'gco-acceptance-aaaaaa-9-2000';
  const TIE_LOWER_PID = 'gco-acceptance-bbbbbb-5-1000';

  it("reads df's available column in GB and the builder's container name", () => {
    const busybox = [
      'Filesystem           1024-blocks    Used Available Capacity Mounted on',
      '/dev/vda1             82249224  37079628  40958960  48% /etc/hostname',
    ].join('\n');
    expect(parseDfAvailableGb(busybox)).toBe(41.9);
    expect(parseDfAvailableGb('df: /var/lib/buildkit: No such file')).toBeUndefined();
    expect(builderContainer(SELF_NAME)).toBe(`buildx_buildkit_${SELF_NAME}0`);
  });

  it('boots the builder and reads df inside it; a failure throws', async () => {
    const df = '1024-blocks Used Available Capacity Mounted on\n/dev/vda1 100 50 10485760 50% /x';
    const docker = fakeDocker((args) => (args[0] === 'exec' ? { exitCode: 0, output: df } : OK));
    expect(await builderDiskFreeGb(SELF_NAME, docker.run)).toBe(10.7);
    expect(docker.calls).toEqual([
      ['buildx', 'inspect', '--bootstrap', SELF_NAME],
      ['exec', builderContainer(SELF_NAME), 'df', '-Pk', '/var/lib/buildkit'],
    ]);
    const down = fakeDocker(() => ({ exitCode: 1, output: 'boom' }));
    await expect(builderDiskFreeGb(SELF_NAME, down.run)).rejects.toThrow('could not start');
  });

  it("lists running harness builders from their containers, and checks one builder's", async () => {
    const ps = fakeDocker(() => ({
      exitCode: 0,
      output: [
        `buildx_buildkit_${OLDER}0`,
        'buildx_buildkit_gco-acceptance-none0',
        'other',
        '',
      ].join('\n'),
    }));
    expect(await runningAcceptanceBuilders(ps.run)).toEqual([OLDER]);
    expect(ps.calls[0]).toEqual([
      'ps',
      '--filter',
      'name=buildx_buildkit_gco-acceptance-',
      '--filter',
      'status=running',
      '--format',
      '{{.Names}}',
    ]);
    const one = fakeDocker(() => ({ exitCode: 0, output: 'abc123\n' }));
    expect(await builderIsRunning(SELF_NAME, one.run)).toBe(true);
    expect(one.calls[0]).toEqual([
      'ps',
      '-q',
      '--filter',
      `name=^buildx_buildkit_${SELF_NAME}0$`,
      '--filter',
      'status=running',
    ]);
    expect(await builderIsRunning(SELF_NAME, fakeDocker().run)).toBe(false);
    expect(one.timeouts).toEqual([DOCKER_CALL_TIMEOUT_MS]);
    // A failed ps is no answer, not "nobody is building".
    const failed = fakeDocker(() => ({ exitCode: 1, output: 'context deadline exceeded' }));
    await expect(runningAcceptanceBuilders(failed.run)).rejects.toThrow('docker ps failed (exit 1)');
  });

  it('asks docker ps again when it fails, and throws naming it rather than answer "not running"', async () => {
    expect(PS_TRIES).toBe(3);
    expect(PS_RETRY_MS).toBe(5_000);
    expect(IS_RUNNING_BOUND_MS).toBe(3 * DOCKER_CALL_TIMEOUT_MS + 2 * PS_RETRY_MS);
    const sleep = vi.fn(() => Promise.resolve());
    let asks = 0;
    const blip = fakeDocker(() =>
      asks++ === 0 ? { exitCode: 1, output: 'error during connect' } : { exitCode: 0, output: 'abc\n' },
    );
    expect(await builderIsRunning(SELF_NAME, blip.run, sleep)).toBe(true);
    expect(sleep.mock.calls).toEqual([[PS_RETRY_MS]]);
    const down = fakeDocker(() => ({ exitCode: 1, output: 'context deadline exceeded' }));
    await expect(builderIsRunning(SELF_NAME, down.run, sleep)).rejects.toThrow(
      `docker ps failed 3 times asking whether builder ${SELF_NAME} runs (exit 1)`,
    );
    expect(down.calls).toHaveLength(PS_TRIES);
  });

  /** A disk check with every reader injected; `free` and `running` answer per call, in order. */
  const check = (
    free: number[],
    running: string[][],
    sorted: (names: readonly string[]) => BuilderSweep = () => ({ stale: [], kept: [] }),
  ) => {
    const sleep = vi.fn<(ms: number) => Promise<void>>(() => Promise.resolve());
    const stop = vi.fn<(name: string) => Promise<boolean>>(() => Promise.resolve(true));
    const remove = vi.fn<(name: string) => Promise<boolean>>(() => Promise.resolve(true));
    let t = 0;
    let reads = 0;
    let lists = 0;
    const opts = {
      freeGb: vi.fn(() => Promise.resolve(free[Math.min(reads++, free.length - 1)] ?? 0)),
      running: () => Promise.resolve(running[Math.min(lists++, running.length - 1)] ?? []),
      stop,
      remove,
      sweep: (names: readonly string[]) => Promise.resolve(sorted(names)),
      sleep: async (ms: number) => {
        t += ms;
        await sleep(ms);
      },
      now: () => t,
    };
    return { opts, sleep, stop, remove };
  };

  it('alone, needs one file of free disk; without waiting, fails at once without it', async () => {
    quiet();
    expect(IMAGE_FILE_NEED_GB).toBe(30);
    expect(E2E_IMAGE_FILE_NEED_GB).toBe(35);
    const enough = check([30], [[], [SELF_NAME]]);
    await reserveDiskForImageFile(SELF_NAME, enough.opts);
    expect(enough.sleep).not.toHaveBeenCalled();
    expect(enough.stop).not.toHaveBeenCalled();
    const short = check([29.9], [[], [SELF_NAME]]);
    await expect(reserveDiskForImageFile(SELF_NAME, { ...short.opts, wait: false })).rejects.toThrow(
      'need 30 GB free on the Docker disk, have 29.9 GB',
    );
    expect(short.sleep).not.toHaveBeenCalled();
    // Reading the disk started the builder; giving up stops it again.
    expect(short.stop.mock.calls).toEqual([[SELF_NAME]]);
  });

  it('alone and short of disk, stops its builder and looks again until the disk frees', async () => {
    quiet();
    // Another runner's engine on the same host disk frees it after two polls.
    const freed = check([29.9, 20, 30], [[], [SELF_NAME]]);
    await reserveDiskForImageFile(SELF_NAME, freed.opts);
    expect(freed.sleep.mock.calls).toEqual([[DISK_POLL_MS], [DISK_POLL_MS]]);
    expect(freed.opts.freeGb).toHaveBeenCalledTimes(3);
    // Stopped after each short read, so it never blocks another run while it waits.
    expect(freed.stop.mock.calls).toEqual([[SELF_NAME], [SELF_NAME]]);
  });

  it('alone and short of disk until the deadline, fails with the shortfall it last read', async () => {
    quiet();
    const short = check([29.9, 25], [[], [SELF_NAME]]);
    await expect(reserveDiskForImageFile(SELF_NAME, short.opts)).rejects.toThrow(
      'need 30 GB free on the Docker disk, have 25 GB. Free space first',
    );
    expect(short.sleep).toHaveBeenCalledTimes(DISK_WAIT_MS / DISK_POLL_MS);
    // Its builder is stopped after every read, the last one included.
    expect(short.stop).toHaveBeenCalledTimes(short.opts.freeGb.mock.calls.length);
  });

  it('builds one image file at a time: waits for any other run inside one, a younger one too', async () => {
    quiet();
    // Plenty of disk: the wait is for the engine, not the disk.
    const younger = check([500], [[YOUNGER], [], [SELF_NAME]]);
    await reserveDiskForImageFile(SELF_NAME, younger.opts);
    expect(younger.sleep).toHaveBeenCalledTimes(1);
    expect(younger.opts.freeGb).toHaveBeenCalledTimes(1);
    // It never started its builder while it waited, so there was nothing to stop.
    expect(younger.stop).not.toHaveBeenCalled();
    const older = check([500], [[OLDER, YOUNGER], [], [SELF_NAME]]);
    await reserveDiskForImageFile(SELF_NAME, older.opts);
    expect(older.sleep.mock.calls).toEqual([[DISK_POLL_MS]]);
    expect(DISK_POLL_MS).toBe(30_000);
  });

  it('two runs that meet at the check both see each other; both wait, the oldest goes first', async () => {
    quiet();
    expect(OLDEST_POLL_DIVISOR).toBe(6);
    // Listed alone, then the other run is there after this one started its builder.
    const oldest = check([500], [[], [SELF_NAME, YOUNGER], [], [SELF_NAME]]);
    await reserveDiskForImageFile(SELF_NAME, oldest.opts);
    expect(oldest.stop.mock.calls).toEqual([[SELF_NAME]]);
    expect(oldest.sleep.mock.calls).toEqual([[DISK_POLL_MS / OLDEST_POLL_DIVISOR]]);
    const younger = check([500], [[], [OLDER, SELF_NAME], [], [SELF_NAME]]);
    await reserveDiskForImageFile(SELF_NAME, younger.opts);
    expect(younger.stop.mock.calls).toEqual([[SELF_NAME]]);
    expect(younger.sleep.mock.calls).toEqual([[DISK_POLL_MS]]);
    // Same start second: the lower pid is the older run, so this one waits the full poll.
    const tie = check([500], [[], [TIE_LOWER_PID, SELF_NAME], [], [SELF_NAME]]);
    await reserveDiskForImageFile(SELF_NAME, tie.opts);
    expect(tie.sleep.mock.calls).toEqual([[DISK_POLL_MS]]);
  });

  it('fails after waiting thirty minutes for another run', async () => {
    quiet();
    expect(DISK_WAIT_MS).toBe(30 * 60_000);
    const stuck = check([500], [[OLDER]]);
    await expect(reserveDiskForImageFile(SELF_NAME, stuck.opts)).rejects.toThrow(
      `waited 30 min for the image file of ${OLDER}`,
    );
    expect(stuck.sleep).toHaveBeenCalledTimes(DISK_WAIT_MS / DISK_POLL_MS);
    expect(stuck.opts.freeGb).not.toHaveBeenCalled();
  });

  it('stops its own builder through docker buildx stop by default', async () => {
    quiet();
    const lists = [[], [OLDER, SELF_NAME], [], [SELF_NAME]];
    let call = 0;
    const docker = fakeDocker();
    await reserveDiskForImageFile(SELF_NAME, {
      run: docker.run,
      freeGb: () => Promise.resolve(IMAGE_FILE_NEED_GB + 15),
      running: () => Promise.resolve(lists[Math.min(call++, lists.length - 1)] ?? []),
      sweep: () => Promise.resolve({ stale: [], kept: [] }),
      sleep: () => Promise.resolve(),
    });
    expect(docker.calls).toEqual([['buildx', 'stop', SELF_NAME]]);
  });

  it('warns when its stop fails, and stops again at the next look', async () => {
    const warn = quiet();
    const lists = [[], [OLDER, SELF_NAME], [OLDER], [], [SELF_NAME]];
    let call = 0;
    let stops = 0;
    const docker = fakeDocker(() => (stops++ === 0 ? { exitCode: 1, output: 'stuck' } : OK));
    await reserveDiskForImageFile(SELF_NAME, {
      run: docker.run,
      freeGb: () => Promise.resolve(IMAGE_FILE_NEED_GB + 15),
      running: () => Promise.resolve(lists[Math.min(call++, lists.length - 1)] ?? []),
      sweep: () => Promise.resolve({ stale: [], kept: [] }),
      sleep: () => Promise.resolve(),
    });
    expect(docker.calls).toEqual([
      ['buildx', 'stop', SELF_NAME],
      ['buildx', 'stop', SELF_NAME],
    ]);
    expect(warn.mock.calls.flat().join('\n')).toContain(`could not stop builder ${SELF_NAME} (exit 1)`);
  });

  it('removes a holder whose run is gone and looks again at once', async () => {
    quiet();
    const dead = check([500], [[OLDER], [], [SELF_NAME]], (names) => ({
      stale: [...names],
      kept: [],
    }));
    await reserveDiskForImageFile(SELF_NAME, dead.opts);
    expect(dead.remove.mock.calls).toEqual([[OLDER]]);
    expect(dead.sleep).not.toHaveBeenCalled();
    expect(dead.opts.freeGb).toHaveBeenCalledTimes(1);
  });

  it('sorts the holders by pid alone by default: removes a dead one, keeps a live one whatever its start', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    // pid 2**30 is no live process on this host; this process's pid is, under any start time.
    const deadName = acceptanceBuilderName({ host: SELF.host, pid: 2 ** 30, start: 900 });
    const liveName = acceptanceBuilderName({ host: SELF.host, pid: process.pid, start: 1 });
    const lists = [[deadName], [liveName], [], [SELF_NAME]];
    let call = 0;
    const docker = fakeDocker();
    const sleep = vi.fn(() => Promise.resolve());
    await reserveDiskForImageFile(SELF_NAME, {
      run: docker.run,
      freeGb: () => Promise.resolve(IMAGE_FILE_NEED_GB + 15),
      running: () => Promise.resolve(lists[Math.min(call++, lists.length - 1)] ?? []),
      sleep,
    });
    expect(docker.calls).toEqual([['buildx', 'rm', '--force', deadName]]);
    expect(sleep).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledWith(`[build-cache] ${liveName} holds the engine: ${KEPT_PID_LIVE}`);
  });

  it('measures its wait on a clock that never steps', async () => {
    quiet();
    let mono = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => mono);
    const wall = vi.spyOn(Date, 'now');
    const sleep = vi.fn((ms: number) => {
      mono += ms;
      // The wall clock jumps two hours ahead at the first poll.
      wall.mockReturnValue(Date.UTC(2030, 0, 1));
      return Promise.resolve();
    });
    const stuck = check([500], [[OLDER]]);
    await expect(
      reserveDiskForImageFile(SELF_NAME, { ...stuck.opts, now: undefined, sleep }),
    ).rejects.toThrow('waited 30 min');
    expect(sleep).toHaveBeenCalledTimes(DISK_WAIT_MS / DISK_POLL_MS);
  });

  it('starts its deadline before its first look, so a slow look counts against the wait', async () => {
    quiet();
    let mono = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => mono);
    const stuck = check([500], [[OLDER]]);
    const running = () => {
      // Every look takes its whole timeout.
      mono += DOCKER_CALL_TIMEOUT_MS;
      return Promise.resolve([OLDER]);
    };
    const sleep = (ms: number) => {
      mono += ms;
      return Promise.resolve();
    };
    await expect(
      reserveDiskForImageFile(SELF_NAME, { ...stuck.opts, now: undefined, running, sleep }),
    ).rejects.toThrow('waited 30 min');
    // A look and a poll per step, 90 s: the 20th step ends exactly at 30 min, and the check
    // throws there. Timed from after the first look, it would look once more.
    expect(mono).toBe(DISK_WAIT_MS);
  });

  it("logs a kept holder's reason once per wait", async () => {
    quiet();
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const live = check([500], [[OLDER], [OLDER], [OLDER], [], [SELF_NAME]], (names) => ({
      stale: [],
      kept: names.map((name) => ({ name, reason: KEPT_LIVE })),
    }));
    await reserveDiskForImageFile(SELF_NAME, live.opts);
    expect(live.sleep).toHaveBeenCalledTimes(3);
    const lines = log.mock.calls.flat().filter((line) => String(line).includes(KEPT_LIVE));
    expect(lines).toEqual([`[build-cache] ${OLDER} holds the engine: ${KEPT_LIVE}`]);
  });

  it('waits when docker ps fails, rather than read it as a free engine', async () => {
    const warn = quiet();
    let call = 0;
    const answers = [undefined, [], [SELF_NAME]];
    const failing = check([500], [[]]);
    const opts = {
      ...failing.opts,
      running: () => {
        const answer = answers[Math.min(call++, answers.length - 1)];
        return answer === undefined
          ? Promise.reject(new Error('[build-cache] docker ps failed (exit 1)'))
          : Promise.resolve(answer);
      },
    };
    await reserveDiskForImageFile(SELF_NAME, opts);
    expect(failing.sleep).toHaveBeenCalledTimes(1);
    expect(failing.opts.freeGb).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls.flat().join('\n')).toContain('docker ps failed');
    call = 0;
    await expect(reserveDiskForImageFile(SELF_NAME, { ...opts, wait: false })).rejects.toThrow(
      `${UNKNOWN_HOLDER} is inside an image file`,
    );
  });

  it('with wait false, looks once: takes a free engine, and throws at once on a held one', async () => {
    quiet();
    const free = check([500], [[], [SELF_NAME]]);
    await reserveDiskForImageFile(SELF_NAME, { ...free.opts, wait: false });
    expect(free.opts.freeGb).toHaveBeenCalledTimes(1);
    const held = check([500], [[], [OLDER, SELF_NAME]]);
    const thrown = reserveDiskForImageFile(SELF_NAME, { ...held.opts, wait: false });
    await expect(thrown).rejects.toThrow(`${OLDER} is inside an image file, and this file took no turn`);
    // It names the hook the turn guard accepts (compose-build-env.unit.test.ts feeds it to the guard).
    await expect(thrown).rejects.toThrow(`give it \`${TURN_HOOK}\` before every hook that builds`);
    expect(held.sleep).not.toHaveBeenCalled();
    // It booted to read the disk, so it stops again before it throws.
    expect(held.stop.mock.calls).toEqual([[SELF_NAME]]);
  });

  it('ends within its hook timeout, with its own message, when every call takes its whole timeout', async () => {
    quiet();
    expect(TURN_START_BOUND_MS).toBe(IS_RUNNING_BOUND_MS + REMOVE_TIMEOUT_MS + DOCKER_CALL_TIMEOUT_MS);
    expect(REMOVE_BOUND_MS).toBe(2 * REMOVE_TIMEOUT_MS + DOCKER_CALL_TIMEOUT_MS);
    expect(RESERVE_OVERRUN_MS).toBe(
      4 * DOCKER_CALL_TIMEOUT_MS + REMOVE_TIMEOUT_MS + REMOVE_BOUND_MS + DISK_POLL_MS,
    );
    expect(IMAGE_FILE_HOOK_TIMEOUT_MS).toBe(TURN_START_BOUND_MS + DISK_WAIT_MS + RESERVE_OVERRUN_MS);
    expect(IMAGE_FILE_HOOK_TIMEOUT_MS).toBe(3_580_000);
    // This process's pid is live, so its holder is kept; pid 2**30 is no process, so its holder is
    // removed, and every removal of it fails.
    const LIVE = acceptanceBuilderName({ host: SELF.host, pid: process.pid, start: 900 });
    const DEAD = acceptanceBuilderName({ host: SELF.host, pid: 2 ** 30, start: 950 });
    const df = '1024-blocks Used Available Capacity Mounted on\n/dev/vda1 1 1 524288000 1% /x';
    /**
     * Every docker call takes its whole timeout. A dead worker left this run's builder running, and
     * `docker ps` fails twice before it says so. A live run holds the engine until `switchAt`; then
     * the engine looks free once, the boot takes its whole timeout, and the dead holder appears.
     */
    const turn = async (switchAt: number) => {
      let t = 0;
      let asks = 0;
      let late = 0;
      const answer = (args: readonly string[]): DockerResult => {
        if (args[0] === 'ps' && args[1] === '-q') {
          return asks++ < PS_TRIES - 1 ? { exitCode: 1, output: 'timeout' } : { exitCode: 0, output: 'abc\n' };
        }
        if (args[0] === 'ps') {
          const names = t < switchAt ? [LIVE] : late++ === 0 ? [] : [DEAD];
          return { exitCode: 0, output: names.map((name) => `${builderContainer(name)}\n`).join('') };
        }
        if (args[0] === 'exec') return { exitCode: 0, output: df };
        if (args[1] === 'rm') return { exitCode: 1, output: `ERROR: no builder "${DEAD}" found` };
        if (args[0] === 'volume') return { exitCode: 1, output: 'volume is in use' };
        return OK;
      };
      let message = '';
      try {
        await takeImageFileTurn(SELF_NAME, {
          run: (args, timeoutMs) => {
            t += timeoutMs;
            return Promise.resolve(answer(args));
          },
          sleep: (ms) => {
            t += ms;
            return Promise.resolve();
          },
          now: () => t,
        });
      } catch (error) {
        message = (error as Error).message;
      }
      releaseTurn();
      return { t, message };
    };
    let longest = 0;
    for (let switchAt = 0; switchAt <= TURN_START_BOUND_MS + DISK_WAIT_MS + 60_000; switchAt += 10_000) {
      const { t, message } = await turn(switchAt);
      expect(message).toMatch(/^\[build-cache\] waited 30 min for the image file of /);
      longest = Math.max(longest, t);
    }
    expect(longest).toBeLessThanOrEqual(IMAGE_FILE_HOOK_TIMEOUT_MS);
    // The budget is tight: the worst case reaches it to within one quick look and one poll.
    expect(longest).toBeGreaterThanOrEqual(
      IMAGE_FILE_HOOK_TIMEOUT_MS - (DOCKER_CALL_TIMEOUT_MS + DISK_POLL_MS),
    );
  });

  it('checks nothing for a builder the harness did not name', async () => {
    const foreign = check([0], [[]]);
    await reserveDiskForImageFile(UNRESOLVABLE_BUILDER, foreign.opts);
    await reserveDiskForImageFile('default', foreign.opts);
    expect(foreign.opts.freeGb).not.toHaveBeenCalled();
  });
});

describe('takeImageFileTurn', () => {
  afterEach(() => releaseTurn());

  /** Answers like a Docker where this run's builder runs `running` and no other run builds. */
  const docker = (running: boolean) => {
    let lists = 0;
    let started = running;
    return fakeDocker((args) => {
      if (args[0] === 'ps' && args[1] === '-q') return { exitCode: 0, output: started ? 'abc\n' : '' };
      if (args[0] === 'ps') return { exitCode: 0, output: lists++ === 0 ? '' : `${builderContainer(SELF_NAME)}\n` };
      if (args[1] === 'stop') started = false;
      if (args[0] === 'exec') {
        return { exitCode: 0, output: '1024-blocks Used Available Capacity Mounted on\n/dev/vda1 1 1 52428800 1% /x' };
      }
      return OK;
    });
  };

  it('takes the turn and records it for this process', async () => {
    quiet();
    const free = docker(false);
    await takeImageFileTurn(SELF_NAME, { run: free.run });
    expect(free.calls.map((call) => call.slice(0, 2).join(' '))).toEqual([
      'ps -q',
      'ps --filter',
      'buildx inspect',
      `exec ${builderContainer(SELF_NAME)}`,
      'ps --filter',
    ]);
    expect(heldTurn()).toBe(SELF_NAME);
  });

  it('prunes and stops a builder a dead worker left running before it checks the disk', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const left = docker(true);
    await takeImageFileTurn(SELF_NAME, { run: left.run });
    expect(left.calls.slice(0, 3)).toEqual([
      ['ps', '-q', '--filter', `name=^${builderContainer(SELF_NAME)}$`, '--filter', 'status=running'],
      ['buildx', 'prune', '--builder', SELF_NAME, '--all', '--force'],
      ['buildx', 'stop', SELF_NAME],
    ]);
    expect(left.calls.map((call) => call[1])).toContain('inspect');
    expect(log.mock.calls.flat().join('\n')).toContain('was still running from a file that never ended');
    expect(heldTurn()).toBe(SELF_NAME);
  });

  it('records no turn when the reservation throws', async () => {
    quiet();
    // A live run (this process's pid) is inside an image file, and a backstop turn never waits.
    const LIVE = acceptanceBuilderName({ host: SELF.host, pid: process.pid, start: 900 });
    const held = fakeDocker((args) => {
      if (args[0] === 'ps' && args[1] === '-q') return { exitCode: 0, output: '' };
      if (args[0] === 'ps') return { exitCode: 0, output: `${builderContainer(LIVE)}\n` };
      return OK;
    });
    await expect(takeImageFileTurn(SELF_NAME, { run: held.run, wait: false })).rejects.toThrow(
      `${LIVE} is inside an image file, and this file took no turn`,
    );
    expect(heldTurn()).toBeUndefined();
  });

  it('throws naming docker ps when it keeps failing, and never stops the builder or records a turn', async () => {
    quiet();
    const down = fakeDocker(() => ({ exitCode: 1, output: 'error during connect' }));
    await expect(
      takeImageFileTurn(SELF_NAME, { run: down.run, sleep: () => Promise.resolve(), wait: false }),
    ).rejects.toThrow(`docker ps failed 3 times asking whether builder ${SELF_NAME} runs`);
    expect(down.calls.every((call) => call[0] === 'ps')).toBe(true);
    expect(heldTurn()).toBeUndefined();
  });
});

describe('pruneAcceptanceBuilder', () => {
  it("empties and stops only this run's running builder", async () => {
    quiet();
    const docker = fakeDocker((args) =>
      args[0] === 'ps'
        ? { exitCode: 0, output: 'abc\n' }
        : args[1] === 'prune'
          ? { exitCode: 0, output: 'ID\tRECLAIMABLE\nTotal:\t15.3GB\n' }
          : OK,
    );
    expect(await pruneAcceptanceBuilder(SELF_NAME, docker.run)).toBe(true);
    expect(docker.calls.slice(1)).toEqual([
      ['buildx', 'prune', '--builder', SELF_NAME, '--all', '--force'],
      ['buildx', 'stop', SELF_NAME],
    ]);
    expect(vi.mocked(console.log)).toHaveBeenCalledWith(
      `[build-cache] pruned builder ${SELF_NAME} after the file: 15.3GB`,
    );
  });

  it('does nothing for a stopped builder, an unset one, or one it did not name', async () => {
    const stopped = fakeDocker();
    expect(await pruneAcceptanceBuilder(SELF_NAME, stopped.run)).toBe(false);
    expect(stopped.calls.map((c) => c[0])).toEqual(['ps']);
    const none = fakeDocker(() => ({ exitCode: 0, output: 'abc' }));
    await pruneAcceptanceBuilder(undefined, none.run);
    await pruneAcceptanceBuilder('default', none.run);
    await pruneAcceptanceBuilder(UNRESOLVABLE_BUILDER, none.run);
    expect(none.calls).toEqual([]);
  });

  it('throws when docker ps cannot say whether the builder runs', async () => {
    const down = fakeDocker(() => ({ exitCode: 1, output: 'error during connect' }));
    await expect(pruneAcceptanceBuilder(SELF_NAME, down.run, () => Promise.resolve())).rejects.toThrow(
      'docker ps failed 3 times',
    );
    expect(down.calls.every((call) => call[0] === 'ps')).toBe(true);
  });
});

describe('stopAcceptanceBuilder', () => {
  it('removes the builder with its state, and reports a failure without throwing', async () => {
    quiet();
    const ok = fakeDocker();
    expect(await stopAcceptanceBuilder(SELF_NAME, ok.run)).toBe(true);
    // No `--keep-state`: the state volume IS the build cache.
    expect(ok.calls).toEqual([['buildx', 'rm', '--force', SELF_NAME]]);

    const warn = quiet();
    const failing = fakeDocker(() => ({ exitCode: 1, output: 'in use' }));
    expect(await stopAcceptanceBuilder(SELF_NAME, failing.run)).toBe(false);
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining(`docker buildx rm --force ${SELF_NAME}`),
    );
    expect(failing.calls).toHaveLength(1);
  });

  it('removes a builder another buildx store holds by its container and its state volume', async () => {
    const warn = quiet();
    const unknown = { exitCode: 1, output: `ERROR: no builder "${SELF_NAME}" found` };
    const other = fakeDocker((args) => (args[0] === 'buildx' ? unknown : OK));
    expect(await stopAcceptanceBuilder(SELF_NAME, other.run)).toBe(true);
    expect(other.calls).toEqual([
      ['buildx', 'rm', '--force', SELF_NAME],
      ['rm', '--force', builderContainer(SELF_NAME)],
      ['volume', 'rm', '--force', `${builderContainer(SELF_NAME)}_state`],
    ]);
    expect(other.timeouts).toEqual([REMOVE_TIMEOUT_MS, DOCKER_CALL_TIMEOUT_MS, REMOVE_TIMEOUT_MS]);
    const inUse = fakeDocker((args) =>
      args[0] === 'buildx' ? unknown : args[0] === 'volume' ? { exitCode: 1, output: 'in use' } : OK,
    );
    expect(await stopAcceptanceBuilder(SELF_NAME, inUse.run)).toBe(false);
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining(`docker volume rm ${builderContainer(SELF_NAME)}_state`),
    );
  });
});

describe('removeBuilderOnExit', () => {
  it('starts a detached removal on exit until it is cancelled', () => {
    const unref = vi.fn();
    const spawnDetached = vi.fn<DetachedSpawn>(() => ({ unref }));
    const target = new EventEmitter();

    const cancel = removeBuilderOnExit(SELF_NAME, spawnDetached, target);
    target.emit('exit');
    expect(spawnDetached).toHaveBeenCalledWith('docker', ['buildx', 'rm', '--force', SELF_NAME], {
      detached: true,
      stdio: 'ignore',
    });
    expect(unref).toHaveBeenCalled();

    spawnDetached.mockClear();
    removeBuilderOnExit(SELF_NAME, spawnDetached, target)();
    cancel();
    target.emit('exit');
    expect(spawnDetached).not.toHaveBeenCalled();
  });
});

describe('runFile gives its command no stdin (gco-devkit#1272)', () => {
  // `execFile` ignores a `stdio` option, so runFile ends the pipe itself. The
  // timeout is far above the asserted bound: a regression shows as the elapsed
  // time and execFile's own kill, not as a vitest timeout.
  it('a command that prompts exits at once with its own exit code and message', async () => {
    const started = Date.now();
    const result = await runFile(
      'sh',
      ['-c', 'printf "Continue? "; read -r answer || { echo "docker prompt got no input" >&2; exit 3; }'],
      15_000,
    );
    const elapsed = Date.now() - started;

    expect(result.exitCode).toBe(3);
    expect(result.output).toContain('docker prompt got no input');
    expect(elapsed, `waited ${elapsed} ms at the prompt`).toBeLessThan(5_000);
  });
});
