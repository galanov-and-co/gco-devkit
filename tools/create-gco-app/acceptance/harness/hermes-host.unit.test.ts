import path from 'node:path';
import { describe, expect, it } from 'vitest';

import type { CommandResult } from './exec.js';
import {
  assertHermesBytecodeHost,
  hermescFor,
  hermescPlatformPath,
  HERMES_HOST_ISSUE,
  HERMES_HOST_REQUIREMENT,
  type HermesHost,
  type HermescRunner,
} from './hermes-host.js';

const APP = '/scaffold/mobile/rider';
const REACT_NATIVE = '/store/react-native';
const COMPILER = '/store/hermes-compiler';

function host(over: Partial<HermesHost> = {}): HermesHost {
  return {
    platform: 'linux',
    arch: 'arm64',
    env: {},
    resolve: (fromDir, request) => {
      if (fromDir === APP && request === 'react-native/package.json') return `${REACT_NATIVE}/package.json`;
      if (fromDir === REACT_NATIVE && request === 'hermes-compiler/package.json') return `${COMPILER}/package.json`;
      throw new Error(`Cannot find module '${request}' from ${fromDir}`);
    },
    ...over,
  };
}

function exited(exitCode: number, output: string): HermescRunner {
  return (hermesc, cwd) =>
    Promise.resolve<CommandResult>({
      exitCode,
      stdout: output,
      stderr: '',
      output,
      timedOut: false,
      command: `${hermesc} -version`,
      cwd,
    });
}

/** What `hermesc -version` 250829098.0.17 prints on a host that runs it. */
const VERSION_OUTPUT =
  'Hermes JavaScript compiler.\n  Hermes release version: 250829098.0.17\n  HBC bytecode version: 98\n';

/** What the arm64 fleet runner printed when the kernel refused the x86-64 ELF (job 133989752195). */
const FLEET_REFUSAL = `${COMPILER}/hermesc/linux64-bin/hermesc: 1: Syntax error: word unexpected (expecting ")")`;

describe('hermescFor — the hermesc Expo runs for an app', () => {
  it.each([
    ['darwin', 'osx-bin/hermesc'],
    ['linux', 'linux64-bin/hermesc'],
    ['win32', 'win64-bin/hermesc.exe'],
  ] as const)('on %s, the hermes-compiler binary %s', (platform, binary) => {
    expect(hermescPlatformPath(platform)).toBe(binary);
    expect(hermescFor(APP, host({ platform }))).toBe(path.join(COMPILER, 'hermesc', binary));
  });

  it('takes REACT_NATIVE_OVERRIDE_HERMES_DIR first, as Expo does', () => {
    expect(hermescFor(APP, host({ env: { REACT_NATIVE_OVERRIDE_HERMES_DIR: '/opt/hermes' } }))).toBe(
      '/opt/hermes/build/bin/hermesc',
    );
  });

  it('refuses a platform Expo has no compiler for', () => {
    expect(() => hermescPlatformPath('freebsd')).toThrow('Expo has no Hermes compiler for host platform freebsd');
  });
});

describe('assertHermesBytecodeHost — the host requirement of run-mobile-hermes-export', () => {
  it('passes a host whose hermesc runs and prints its bytecode version', async () => {
    await expect(assertHermesBytecodeHost(APP, exited(0, VERSION_OUTPUT), host())).resolves.toBeUndefined();
  });

  it('fails an arm64 Linux host the kernel refuses the x86-64 hermesc on, naming the requirement and the issue', async () => {
    const failure = assertHermesBytecodeHost(APP, exited(2, FLEET_REFUSAL), host());
    await expect(failure).rejects.toThrow(HERMES_HOST_REQUIREMENT);
    await expect(failure).rejects.toThrow(HERMES_HOST_ISSUE);
    await expect(failure).rejects.toThrow('this linux/arm64 host');
    await expect(failure).rejects.toThrow('Syntax error: word unexpected');
  });

  it('fails a hermesc that exits 0 without printing its bytecode version', async () => {
    await expect(assertHermesBytecodeHost(APP, exited(0, 'Hermes JavaScript compiler.\n'), host())).rejects.toThrow(
      HERMES_HOST_ISSUE,
    );
  });

  it('fails a hermesc that cannot be spawned, naming the requirement', async () => {
    const run: HermescRunner = () => Promise.reject(new Error('Failed to spawn: ENOEXEC'));
    const failure = assertHermesBytecodeHost(APP, run, host());
    await expect(failure).rejects.toThrow(HERMES_HOST_REQUIREMENT);
    await expect(failure).rejects.toThrow('ENOEXEC');
  });

  it('fails an app whose react-native does not resolve, naming the requirement', async () => {
    const failure = assertHermesBytecodeHost('/elsewhere', exited(0, VERSION_OUTPUT), host());
    await expect(failure).rejects.toThrow(HERMES_HOST_REQUIREMENT);
    await expect(failure).rejects.toThrow("Cannot find module 'react-native/package.json'");
  });
});
