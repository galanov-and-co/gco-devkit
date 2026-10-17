import { execFileSync } from 'node:child_process';
import { accessSync, constants, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * The file holding the goose version this package runs, published with it (`goose-version` at the package
 * root, beside `src/` and `dist/`). A project takes every goose it runs from the installed copy: the
 * migration image builds goose at this version, the Go service's `Makefile` runs it, and `gco-doctor` 4
 * fails a go.mod whose goose library differs.
 */
export const GOOSE_VERSION_FILE = fileURLToPath(new URL('../goose-version', import.meta.url));

/** The version in a goose-version file: one `vX.Y.Z` line, else refused by the file's path. */
export function readGooseVersion(file: string = GOOSE_VERSION_FILE): string {
  const version = readFileSync(file, 'utf-8').trim();
  if (!/^v\d+\.\d+\.\d+$/.test(version)) {
    throw new Error(`${file} holds ${JSON.stringify(version)}, not one goose version (vX.Y.Z)`);
  }
  return version;
}

/** The goose this runner applies migrations with. */
export const GOOSE_VERSION = readGooseVersion();

/** Runs `cmd args` and returns its stdout, or null when it cannot start or exits non-zero. */
export type Probe = (cmd: string, args: string[]) => string | null;

const execProbe: Probe = (cmd, args) => {
  try {
    return execFileSync(cmd, args, { encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'] });
  } catch {
    return null;
  }
};

/**
 * Runs goose with the given arguments, stdio inherited. `dbUrl` reaches goose in its environment
 * (`GOOSE_DBSTRING`), never in its arguments, so no error or process listing carries the password.
 */
export type GooseRunner = (args: string[], dbUrl?: string) => void;

/** Where `cmd` is on PATH: the first directory holding an executable of that name, else undefined. */
export type Locate = (cmd: string) => string | undefined;

const locateOnPath: Locate = (cmd) => {
  for (const dir of (process.env['PATH'] ?? '').split(path.delimiter)) {
    if (!dir) continue;
    const candidate = path.join(dir, cmd);
    try {
      accessSync(candidate, constants.X_OK);
      return candidate;
    } catch {
      // not here
    }
  }
  return undefined;
};

/**
 * The goose command: goose on PATH when it is `GOOSE_VERSION` (the migration image builds exactly
 * that one, from this package's goose-version file), else `GOOSE_VERSION` through `go run`. A PATH goose
 * at another version, often a system package, is passed over with a note rather than refused: go is on
 * every machine that builds the Go service, and `go run` gives the pinned version there, so refusing
 * would stop a migration that can run at the right version. With no go, nothing can run the pin, and a
 * migration is never applied by another goose: refused, naming both versions, where that goose is, and
 * the file the pin comes from.
 */
export function resolveGoose(
  probe: Probe = execProbe,
  note: (message: string) => void = console.error,
  locate: Locate = locateOnPath,
): string[] {
  const reported = probe('goose', ['--version']);
  const onPath = reported === null ? undefined : (/v\d+\.\d+\.\d+\S*/.exec(reported)?.[0] ?? 'an unknown version');
  if (onPath === GOOSE_VERSION) return ['goose'];
  const pinned = `github.com/pressly/goose/v3/cmd/goose@${GOOSE_VERSION}`;
  const found = onPath && `goose on PATH (${locate('goose') ?? 'goose'}) is ${onPath}, not ${GOOSE_VERSION}`;
  if (probe('go', ['version']) !== null) {
    if (found) note(`${found}: running ${GOOSE_VERSION} through go run`);
    return ['go', 'run', pinned];
  }
  throw new Error(
    (found
      ? `${found}, the version this postgres-migrate pins in ${GOOSE_VERSION_FILE}, and go is not available to run ${GOOSE_VERSION}.\n`
      : 'goose is not installed and go is not available.\n') +
      'Install goose: https://pressly.github.io/goose/installation/\n' +
      `  or run:  go install ${pinned}`,
  );
}

/** goose's command in its arguments: the first that is neither a flag nor a flag's value. */
export function gooseCommand(args: string[]): string {
  for (let i = 0; i < args.length; i++) {
    if (args[i]!.startsWith('-')) {
      i++;
      continue;
    }
    return args[i]!;
  }
  return 'goose';
}

/** Why a child process failed, from its error: exit code, signal, or why it never started. */
export function gooseFailure(err: unknown): string {
  const { status, signal, code } = err as { status?: number | null; signal?: string | null; code?: string };
  if (status != null) return `exit code ${status}`;
  if (signal != null) return `signal ${signal}`;
  return `it did not start: ${code ?? 'unknown error'}`;
}

/** The goose on this machine, resolved once, at the first call. */
export function systemGoose(): GooseRunner {
  let cmd: string[] | undefined;
  return (args, dbUrl) => {
    cmd ??= resolveGoose();
    const [bin, ...rest] = cmd;
    const env = dbUrl === undefined ? process.env : { ...process.env, GOOSE_DRIVER: 'postgres', GOOSE_DBSTRING: dbUrl };
    try {
      execFileSync(bin!, [...rest, ...args], { stdio: 'inherit', env });
    } catch (err) {
      // Rethrown without the child-process error, which names the whole command line.
      throw new Error(`goose ${gooseCommand(args)} failed (${gooseFailure(err)})`);
    }
  };
}

/**
 * goose's arguments for one schema: its migrations directory and its version table inside it.
 * The database is the runner's `dbUrl`, passed in goose's environment.
 */
export function gooseArgs(migrationsDir: string, schema: string, command: string): string[] {
  return ['-dir', migrationsDir, '-table', `${schema}.goose_version`, command];
}
