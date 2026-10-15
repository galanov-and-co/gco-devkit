import { execFileSync } from 'node:child_process';

export const GOOSE_VERSION = 'v3.24.0';

/** Runs goose with the given arguments; stdio is inherited. */
export type GooseRunner = (args: string[]) => void;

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
  return (args) => {
    cmd ??= resolveGoose();
    const [bin, ...rest] = cmd;
    execFileSync(bin!, [...rest, ...args], { stdio: 'inherit' });
  };
}

/** goose's arguments for one schema: its migrations directory and its version table inside it. */
export function gooseArgs(migrationsDir: string, schema: string, dbUrl: string, command: string): string[] {
  return ['-dir', migrationsDir, '-table', `${schema}.goose_version`, 'postgres', dbUrl, command];
}
