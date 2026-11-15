import { describe, expect, it, vi } from 'vitest';
import {
  ACCEPTANCE_BUILDER_PREFIX,
  BUILDX_BUILDER_ENV,
  acceptanceBuilderName,
  parseBuilderNames,
  staleAcceptanceBuilders,
  startAcceptanceBuilder,
  stopAcceptanceBuilder,
  type DockerResult,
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

const lsLine = (name: string): string =>
  JSON.stringify({ Name: name, Driver: 'docker-container', Nodes: [{ Name: `${name}0` }] });

describe('parseBuilderNames', () => {
  it('reads builder names and never a node name', () => {
    const output = [lsLine('gco-acceptance-42'), lsLine('default'), ''].join('\n');
    expect(parseBuilderNames(output)).toEqual(['gco-acceptance-42', 'default']);
  });
});

describe('staleAcceptanceBuilders', () => {
  it("selects only this harness's builders whose process is gone", () => {
    const alive = new Set([7]);
    const stale = staleAcceptanceBuilders(
      [
        'default',
        'desktop-linux',
        'gco-acceptance-7',
        'gco-acceptance-8',
        'gco-acceptance-9',
        'gco-acceptance-x',
        'my-gco-acceptance-8',
      ],
      'gco-acceptance-9',
      (pid) => alive.has(pid),
    );
    expect(stale).toEqual(['gco-acceptance-8']);
  });
});

describe('startAcceptanceBuilder', () => {
  it('creates a docker-container builder for this run and exports it in BUILDX_BUILDER', async () => {
    const env: NodeJS.ProcessEnv = {};
    const docker = fakeDocker((args) =>
      args[1] === 'ls'
        ? { exitCode: 0, output: `${lsLine('default')}\n` }
        : { exitCode: 0, output: '' },
    );
    const name = await startAcceptanceBuilder({ run: docker.run, env, pid: 1234 });
    expect(name).toBe(`${ACCEPTANCE_BUILDER_PREFIX}1234`);
    expect(env[BUILDX_BUILDER_ENV]).toBe(name);
    expect(docker.calls).toEqual([
      ['buildx', 'ls', '--format', 'json'],
      ['buildx', 'create', '--name', 'gco-acceptance-1234', '--driver', 'docker-container'],
    ]);
  });

  it("removes a killed run's builder and leaves a live run's alone", async () => {
    const docker = fakeDocker((args) =>
      args[1] === 'ls'
        ? {
            exitCode: 0,
            output: [lsLine('gco-acceptance-11'), lsLine('gco-acceptance-22')].join('\n'),
          }
        : { exitCode: 0, output: '' },
    );
    await startAcceptanceBuilder({
      run: docker.run,
      env: {},
      pid: 33,
      isAlive: (pid) => pid === 22,
    });
    expect(docker.calls).toContainEqual(['buildx', 'rm', '--force', 'gco-acceptance-11']);
    expect(docker.calls.flat()).not.toContain('gco-acceptance-22');
  });

  it('never prunes the shared build cache', async () => {
    const docker = fakeDocker((args) =>
      args[1] === 'ls'
        ? { exitCode: 0, output: lsLine('gco-acceptance-5') }
        : { exitCode: 0, output: '' },
    );
    await startAcceptanceBuilder({ run: docker.run, env: {}, pid: 6, isAlive: () => false });
    await stopAcceptanceBuilder(acceptanceBuilderName(6), docker.run);
    expect(docker.calls.flat()).not.toContain('prune');
  });

  it('creates nothing on a host without Buildx', async () => {
    const env: NodeJS.ProcessEnv = {};
    const docker = fakeDocker(() => ({ exitCode: 127, output: 'docker: not found' }));
    expect(await startAcceptanceBuilder({ run: docker.run, env, pid: 1 })).toBeUndefined();
    expect(env[BUILDX_BUILDER_ENV]).toBeUndefined();
    expect(docker.calls).toHaveLength(1);
  });

  it('throws rather than fall back to the default builder when create fails', async () => {
    const env: NodeJS.ProcessEnv = {};
    const docker = fakeDocker((args) =>
      args[1] === 'create' ? { exitCode: 1, output: 'boom' } : { exitCode: 0, output: '' },
    );
    await expect(startAcceptanceBuilder({ run: docker.run, env, pid: 1 })).rejects.toThrow(
      'could not create',
    );
    expect(env[BUILDX_BUILDER_ENV]).toBeUndefined();
  });
});

describe('stopAcceptanceBuilder', () => {
  it('removes the builder with its state, and reports a failure without throwing', async () => {
    const ok = fakeDocker();
    expect(await stopAcceptanceBuilder('gco-acceptance-3', ok.run)).toBe(true);
    // No `--keep-state`: the state volume IS the build cache.
    expect(ok.calls).toEqual([['buildx', 'rm', '--force', 'gco-acceptance-3']]);

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const failing = fakeDocker(() => ({ exitCode: 1, output: 'in use' }));
    expect(await stopAcceptanceBuilder('gco-acceptance-3', failing.run)).toBe(false);
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('docker buildx rm --force gco-acceptance-3'),
    );
    warn.mockRestore();
  });
});
