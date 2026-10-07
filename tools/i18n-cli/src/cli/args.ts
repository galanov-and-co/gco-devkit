/**
 * What every command's flags share: `--help` and `-h`, and the usage error a flag `parseArgs` refuses becomes.
 */

/** The `help` option of each command's `parseArgs` call: the command prints its usage on stdout and exits 0. */
export const HELP = { type: 'boolean', short: 'h', default: false } as const;

/** A flag the command does not take, a flag without its value or a stray argument: cli.ts exits 2 with both lines. */
export class UsageError extends Error {
  readonly usage: string;

  constructor(message: string, usage: string) {
    super(message);
    this.usage = usage;
  }
}

/** Runs a `parseArgs` call. @throws UsageError with `usage` for what `parseArgs` refuses. */
export function flags<T>(usage: string, parse: () => T): T {
  try {
    return parse();
  } catch (error) {
    if (String((error as { code?: unknown }).code).startsWith('ERR_PARSE_ARGS_')) throw new UsageError((error as Error).message, usage);
    throw error;
  }
}
