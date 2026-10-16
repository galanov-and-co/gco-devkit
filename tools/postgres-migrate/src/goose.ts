import { execFileSync } from 'node:child_process';

export const GOOSE_VERSION = 'v3.24.0';

/**
 * Runs goose with the given arguments, stdio inherited. `dbUrl` reaches goose in its environment
 * (`GOOSE_DBSTRING`), never in its arguments, so no error or process listing carries the password.
 */
export type GooseRunner = (args: string[], dbUrl?: string) => void;

function resolveGoose(): string[] {
  try {
    execFileSync('goose', ['--version'], { stdio: 'ignore' });
    return ['goose'];
  } catch {
    // not on PATH — fall through to the go run fallback
  }
  try {
    execFileSync('go', ['version'], { stdio: 'ignore' });
    return ['go', 'run', `github.com/pressly/goose/v3/cmd/goose@${GOOSE_VERSION}`];
  } catch {
    throw new Error(
      'goose is not installed and go is not available.\n' +
        'Install goose: https://pressly.github.io/goose/installation/\n' +
        `  or run:  go install github.com/pressly/goose/v3/cmd/goose@${GOOSE_VERSION}`,
    );
  }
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
      const { status, signal } = err as { status?: number | null; signal?: string | null };
      throw new Error(`goose ${args.at(-1)} failed (${status != null ? `exit code ${status}` : `signal ${signal}`})`);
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
