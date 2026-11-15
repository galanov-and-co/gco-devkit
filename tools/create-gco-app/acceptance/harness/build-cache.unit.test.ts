import { spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  BUILDER_CREATE_ARGS,
  START_TOLERANCE_S,
  BUILDX_BUILDER_ENV,
  KEPT_LIVE,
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
  type DetachedSpawn,
  type DockerResult,
  type HostIdentity,
} from './build-cache.js';

/** A `docker` stand-in that records every call and answers from `answer`. */
function fakeDocker(
  answer: (args: readonly string[]) => DockerResult = () => ({ exitCode: 0, output: '' }),
) {
  const calls: string[][] = [];
  const run = vi.fn((args: readonly string[]) => {
    calls.push([...args]);
    return Promise.resolve(answer(args));
  });
  return { calls, run };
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
    expect(machine?.source).toBe(
      onDarwin ? 'IOPlatformUUID' : machine === undefined ? undefined : '/etc/machine-id',
    );
    expect(machine?.value ?? '').toMatch(
      onDarwin ? /^[0-9A-F]{8}(-[0-9A-F]{4}){3}-[0-9A-F]{12}$/ : /^([0-9a-f]{32})?$/,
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
      isAlive,
      (pid) => Promise.resolve(starts[pid] ?? 'gone'),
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
      '--buildkitd-flags',
      '--allow-insecure-entitlement=network.host --oci-worker-gc --oci-worker-gc-keepstorage=1000,5000,20000',
    ]);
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
    expect(env[BUILDX_BUILDER_ENV]).toBeUndefined();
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
