import { execFileSync } from 'node:child_process';

/**
 * The goose this runner applies migrations with: the scaffold's go.mod goose version, which the Go
 * service's `Makefile`, its `pkg/testutil` and the migration image also run. create-gco-app's
 * `toolchain-alignment.test.ts` fails when they differ.
 */
export const GOOSE_VERSION = 'v3.27.2';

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

/**
 * The goose command: goose on PATH when it is `GOOSE_VERSION` (the migration image installs exactly
 * that one), else `GOOSE_VERSION` through `go run`. A PATH goose at another version, often a system
 * package, is passed over with a note rather than refused: go is on every machine that builds the Go
 * service, and `go run` gives the pinned version there, so refusing would stop a migration that can run
 * at the right version. With no go, nothing can run the pin, and a migration is never applied by
 * another goose: refused, naming both versions.
 */
export function resolveGoose(probe: Probe = execProbe, note: (message: string) => void = console.error): string[] {
  const reported = probe('goose', ['--version']);
  const onPath = reported === null ? undefined : (/v\d+\.\d+\.\d+\S*/.exec(reported)?.[0] ?? 'an unknown version');
  if (onPath === GOOSE_VERSION) return ['goose'];
  const pinned = `github.com/pressly/goose/v3/cmd/goose@${GOOSE_VERSION}`;
  if (probe('go', ['version']) !== null) {
    if (onPath) note(`goose on PATH is ${onPath}, not ${GOOSE_VERSION}: running ${GOOSE_VERSION} through go run`);
    return ['go', 'run', pinned];
  }
  throw new Error(
    (onPath
      ? `goose on PATH is ${onPath}, not ${GOOSE_VERSION}, and go is not available to run ${GOOSE_VERSION}.\n`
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
