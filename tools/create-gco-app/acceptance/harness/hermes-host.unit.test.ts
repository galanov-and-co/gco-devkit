import { readFileSync } from 'node:fs';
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
import { HERMES_EXPORT_ROW_KEYS } from './run.js';

const APP = '/scaffold/mobile/rider';
const REACT_NATIVE = '/store/react-native';
const COMPILER = '/store/hermes-compiler';

/** The binary a scaffold's install holds: `hermes-compiler`'s, for every platform. */
const shipped = (file: string): boolean => file.startsWith(`${COMPILER}/hermesc/`);

function host(over: Partial<HermesHost> = {}): HermesHost {
  return {
    platform: 'linux',
    arch: 'arm64',
    env: {},
    exists: shipped,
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

describe('hermescFor — the hermesc Expo runs for an app (@expo/metro-config 57.0.14 exportHermes.js)', () => {
  const OVERRIDE = '/opt/hermes';
  const SOURCE_BUILD = `${REACT_NATIVE}/ReactAndroid/hermes-engine/build/hermes/bin/hermesc`;

  it.each([
    ['darwin', 'osx-bin/hermesc'],
    ['linux', 'linux64-bin/hermesc'],
    ['win32', 'win64-bin/hermesc.exe'],
  ] as const)('on %s, the hermes-compiler binary %s', (platform, binary) => {
    expect(hermescPlatformPath(platform)).toBe(binary);
    expect(hermescFor(APP, host({ platform }))).toBe(`${COMPILER}/hermesc/${binary}`);
  });

  it('takes REACT_NATIVE_OVERRIDE_HERMES_DIR first when its hermesc exists', () => {
    const exists = (file: string): boolean => file === `${OVERRIDE}/build/bin/hermesc` || shipped(file);
    expect(hermescFor(APP, host({ env: { REACT_NATIVE_OVERRIDE_HERMES_DIR: OVERRIDE }, exists }))).toBe(
      `${OVERRIDE}/build/bin/hermesc`,
    );
  });

  it('falls through an override whose hermesc is missing to the next candidate, as Expo does', () => {
    expect(hermescFor(APP, host({ env: { REACT_NATIVE_OVERRIDE_HERMES_DIR: OVERRIDE } }))).toBe(
      `${COMPILER}/hermesc/linux64-bin/hermesc`,
    );
  });

  it('takes a source-built hermesc in react-native before the hermes-compiler one', () => {
    const exists = (file: string): boolean => file === SOURCE_BUILD || shipped(file);
    expect(hermescFor(APP, host({ exists }))).toBe(SOURCE_BUILD);
  });

  it("falls back to react-native's sdks/hermesc when hermes-compiler holds none", () => {
    const sdks = `${REACT_NATIVE}/sdks/hermesc/linux64-bin/hermesc`;
    expect(hermescFor(APP, host({ exists: (file) => file === sdks }))).toBe(sdks);
  });

  it("takes the hermes-compiler binary before react-native's sdks/hermesc when both exist", () => {
    const sdks = `${REACT_NATIVE}/sdks/hermesc/linux64-bin/hermesc`;
    const exists = (file: string): boolean => file === sdks || shipped(file);
    expect(hermescFor(APP, host({ exists }))).toBe(`${COMPILER}/hermesc/linux64-bin/hermesc`);
  });

  it("throws Expo's own error when no candidate exists", () => {
    expect(() => hermescFor(APP, host({ exists: () => false }))).toThrow('Cannot find the hermesc executable.');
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

  it('fails a hermesc that exits non-zero even though it printed its bytecode version', async () => {
    const failure = assertHermesBytecodeHost(APP, exited(1, VERSION_OUTPUT), host());
    await expect(failure).rejects.toThrow(HERMES_HOST_REQUIREMENT);
    await expect(failure).rejects.toThrow('-version exited 1');
  });

  it('fails an app with no hermesc where Expo looks, naming the requirement', async () => {
    const failure = assertHermesBytecodeHost(APP, exited(0, VERSION_OUTPUT), host({ exists: () => false }));
    await expect(failure).rejects.toThrow(HERMES_HOST_REQUIREMENT);
    await expect(failure).rejects.toThrow('Cannot find the hermesc executable.');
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

describe('run-mobile-hermes-export — every row checks the host before it exports', () => {
  // Read as text: the rows are acceptance tests and cannot run here. A row that lost its
  // `await hermesHost(...)` would still fail on an unfit host, but inside Metro and without the
  // requirement named, so the call is pinned. Each row registers through `it.skipIf(gate.skip)(`.
  const source = readFileSync(new URL('../tests/run-mobile-hermes-export.acceptance.test.ts', import.meta.url), 'utf8');
  const rows = source.split('it.skipIf(gate.skip)(').slice(1);

  it('registers one row per HERMES_EXPORT_ROW_KEYS key', () => {
    expect(rows).toHaveLength(HERMES_EXPORT_ROW_KEYS.length);
  });

  it.each(rows.map((row) => [row.slice(0, row.indexOf(',')).trim(), row] as const))(
    '%s awaits hermesHost before its first command',
    (_title, row) => {
      const check = row.indexOf('await hermesHost(');
      const commands = ['runCommand(', 'withMutatedCopy('].map((call) => row.indexOf(call)).filter((at) => at >= 0);
      expect(commands.length).toBeGreaterThan(0);
      expect(check).toBeGreaterThanOrEqual(0);
      expect(check).toBeLessThan(Math.min(...commands));
    },
  );
});
