/**
 * The host requirement of the rows that compile Hermes bytecode
 * (`run-mobile-hermes-export`): the host must run the `hermesc` binary Expo picks
 * for it.
 *
 * WHY. `expo export` compiles the bundle with a `hermesc` that
 * `@expo/metro-config` picks (`build/serializer/exportHermes.js`,
 * `importHermesCommandFromProject`, read at 57.0.14), and in a scaffold that is
 * the one react-native's `hermes-compiler` package ships. Expo chooses its
 * directory by `os.platform()` alone: `osx-bin` on darwin, `linux64-bin` on
 * linux, `win64-bin` on win32, with no check of the CPU. `linux64-bin/hermesc` is
 * an x86-64 ELF and the package ships no other Linux build, so on an arm64 Linux
 * host without x86 emulation the export dies in hermesc (gco-devkit#1311). macOS
 * ships a universal binary; an arm64 Linux host with binfmt emulation (Rosetta,
 * QEMU) runs the x86-64 one.
 *
 * So the requirement is checked by running that binary, not by reading the
 * architecture: `hermesc -version` must exit 0 and print its bytecode version.
 * A host that cannot run it fails the row with a message naming the requirement
 * and the issue. It never skips: the rows have no capability gate to fall back to.
 */

import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

import { runCommand, type CommandResult } from './exec.js';

/** What a host that runs the bytecode rows needs, as a failure message names it. */
export const HERMES_HOST_REQUIREMENT =
  'an x86-64 host for Hermes bytecode (or one that runs x86-64 binaries)';

/** The issue that records why the rows need it. */
export const HERMES_HOST_ISSUE = 'galanov-and-co/gco-devkit#1311';

/** The line `hermesc -version` prints only once the binary really ran. */
const HERMESC_VERSION_LINE = /^\s*HBC bytecode version: \d+\s*$/m;

/**
 * The binary under `hermes-compiler/hermesc/` (and `react-native/sdks/hermesc/`)
 * that Expo chooses for `platform`, as `getHermesCommandPlatform()` in
 * `@expo/metro-config@57.0.14` `build/serializer/exportHermes.js` maps it.
 */
export function hermescPlatformPath(platform: NodeJS.Platform): string {
  switch (platform) {
    case 'darwin':
      return 'osx-bin/hermesc';
    case 'linux':
      return 'linux64-bin/hermesc';
    case 'win32':
      return 'win64-bin/hermesc.exe';
    default:
      throw new Error(`Expo has no Hermes compiler for host platform ${platform}`);
  }
}

/** What {@link hermescFor} reads; the defaults are this process's. */
export interface HermesHost {
  readonly platform: NodeJS.Platform;
  readonly arch: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  /** Resolve `request` from the directory `fromDir`, as `resolve-from` does. */
  readonly resolve: (fromDir: string, request: string) => string;
  /** Whether a file is at `file`, as `fs.existsSync` answers. */
  readonly exists: (file: string) => boolean;
}

const THIS_HOST: HermesHost = {
  platform: process.platform,
  arch: process.arch,
  env: process.env,
  resolve: (fromDir, request) => createRequire(path.join(fromDir, 'noop.js')).resolve(request),
  exists: (file) => existsSync(file),
};

/**
 * The `hermesc` Expo runs for the app at `appDir`, found the way
 * `importHermesCommandFromProject` in `@expo/metro-config@57.0.14`
 * `build/serializer/exportHermes.js` finds it: map the platform, resolve
 * react-native from the app and `hermes-compiler` from react-native, then take
 * the first of these that exists —
 *
 *  1. `$REACT_NATIVE_OVERRIDE_HERMES_DIR/build/bin/hermesc`, when the variable is set;
 *  2. `<react-native>/ReactAndroid/hermes-engine/build/hermes/bin/hermesc` (built from source);
 *  3. `<hermes-compiler>/hermesc/<platform binary>`;
 *  4. `<react-native>/sdks/hermesc/<platform binary>`.
 *
 * With none present it throws Expo's own `Cannot find the hermesc executable.`
 */
export function hermescFor(appDir: string, host: HermesHost = THIS_HOST): string {
  const platformExecutable = hermescPlatformPath(host.platform);
  const reactNative = path.dirname(host.resolve(appDir, 'react-native/package.json'));
  const compiler = path.dirname(host.resolve(reactNative, 'hermes-compiler/package.json'));
  const override = host.env['REACT_NATIVE_OVERRIDE_HERMES_DIR'];
  const candidates = [
    override ? `${override}/build/bin/hermesc` : '',
    `${reactNative}/ReactAndroid/hermes-engine/build/hermes/bin/hermesc`,
    `${compiler}/hermesc/${platformExecutable}`,
    `${reactNative}/sdks/hermesc/${platformExecutable}`,
  ];
  const found = candidates.find((candidate) => candidate !== '' && host.exists(candidate));
  if (found === undefined) throw new Error('Cannot find the hermesc executable.');
  return found;
}

/** The failure message for a host that could not run `hermesc`. */
export function hermesHostFailure(hermesc: string, host: Pick<HermesHost, 'platform' | 'arch'>, detail: string): string {
  return (
    `this file needs ${HERMES_HOST_REQUIREMENT}, and this ${host.platform}/${host.arch} host ` +
    `cannot run ${hermesc} (see ${HERMES_HOST_ISSUE}):\n${detail}`
  );
}

/** Runs `hermesc -version`; the default is the harness's `runCommand`. */
export type HermescRunner = (hermesc: string, cwd: string) => Promise<CommandResult>;

const runHermesc: HermescRunner = (hermesc, cwd) => runCommand(hermesc, ['-version'], { cwd, timeout: 60_000 });

/**
 * Throw unless this host runs the `hermesc` Expo picks for the app at `appDir`.
 * The message names {@link HERMES_HOST_REQUIREMENT} and {@link HERMES_HOST_ISSUE}
 * whatever went wrong: no candidate binary, the binary refused by the kernel, or
 * run without exiting 0 and printing its bytecode version.
 */
export async function assertHermesBytecodeHost(
  appDir: string,
  run: HermescRunner = runHermesc,
  host: HermesHost = THIS_HOST,
): Promise<void> {
  let hermesc = '<unresolved hermesc>';
  let result: CommandResult;
  try {
    hermesc = hermescFor(appDir, host);
    result = await run(hermesc, appDir);
  } catch (error) {
    throw new Error(hermesHostFailure(hermesc, host, error instanceof Error ? error.message : String(error)), {
      cause: error,
    });
  }
  if (result.exitCode !== 0 || !HERMESC_VERSION_LINE.test(result.output)) {
    throw new Error(
      hermesHostFailure(hermesc, host, `${hermesc} -version exited ${result.exitCode}:\n${result.output.slice(-1500)}`),
    );
  }
}
