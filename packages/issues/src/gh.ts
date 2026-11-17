// The `gh` runner and the exit-code triad every verb reports through.
//
// NO CREDENTIAL IS HANDLED HERE. Every call shells out to `gh`, which supplies its own
// auth; this package never reads, writes or handles a token value
// (`portfolio/rules/secrets.md`). In CI the credential is whatever `gh` was given.
//
// INJECTABLE, exactly as `main({ gh })` was in `gco-portfolio/scripts/work.mjs`: every
// verb receives a `GhRunner` and calls nothing else, so the test suite drives every verb
// against a double and never spawns a process.

import { spawn } from 'node:child_process';

/** The verb did what it was asked. `log` also returns this after a failed comment. */
export const EXIT_OK = 0;

/** The verb refused: a bad value, a missing rationale, an ungroomed issue. */
export const EXIT_REFUSED = 1;

/**
 * The verb could not run: `gh` is absent, unauthenticated, or answered with something
 * unusable. Distinct from a refusal so a caller can tell "you asked for the wrong thing"
 * from "nothing was attempted".
 */
export const EXIT_CANNOT_RUN = 2;

export type ExitCode = typeof EXIT_OK | typeof EXIT_REFUSED | typeof EXIT_CANNOT_RUN;

/** What one `gh` invocation came back with. Never a thrown error. */
export interface GhResult {
  code: number;
  stdout: string;
  stderr: string;
  /** `ENOENT` when the binary is absent; `null` when `gh` ran at all. */
  spawnError: string | null;
}

export type GhRunner = (options: { args: string[] }) => Promise<GhResult>;

/**
 * Run `gh` and capture its output. Never throws and never rejects: a command that exits
 * non-zero, and a command that could not be spawned at all, both resolve.
 *
 * A spawn failure resolves with code 127 — the shell convention for "command not found" —
 * and carries the underlying `spawnError` code, which is what lets a caller tell "`gh` is
 * not installed" from "`gh` ran and refused".
 */
export const runGh: GhRunner = ({ args }) =>
  new Promise((resolve) => {
    const child = spawn('gh', args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString();
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    child.on('error', (err: NodeJS.ErrnoException) =>
      resolve({ code: 127, stdout, stderr: String(err.message), spawnError: err.code ?? 'ESPAWN' }),
    );
    child.on('close', (code: number | null) =>
      resolve({ code: code ?? 1, stdout, stderr, spawnError: null }),
    );
  });

/** `gh`'s own last words, indented, when it had any. */
export function ghSaid(result: Pick<GhResult, 'code' | 'stderr' | 'spawnError'>): string[] {
  if (result.spawnError === 'ENOENT') {
    return ['  `gh` is not installed — install it from https://cli.github.com.'];
  }
  const lines = String(result.stderr ?? '')
    .trim()
    .split('\n')
    .filter((line) => line.trim().length > 0);
  const head = `  \`gh\` exited ${result.code}.`;
  return lines.length === 0 ? [head] : [head, ...lines.map((line) => `    ${line.trim()}`)];
}

/** Parse JSON output, returning null rather than throwing. */
export function parseJson(stdout: string): unknown {
  try {
    return JSON.parse(stdout) as unknown;
  } catch {
    return null;
  }
}

/**
 * Quote a value for a GraphQL string literal.
 *
 * Used ONLY for values this package controls or has already validated — node IDs, owner
 * and repository names, dates. Free text a person typed (a title, a body, a rationale, a
 * log message) travels as a GraphQL VARIABLE instead, because a raw newline is not legal
 * inside a GraphQL string literal and a body is exactly where one appears.
 */
export function graphqlString(value: string | number | null | undefined): string {
  return `"${String(value ?? '')
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\n/g, '\\n')}"`;
}

/** The `gh api graphql` argument vector for one request. */
export function graphqlArgs({
  query,
  variables = {},
}: {
  query: string;
  variables?: Record<string, string>;
}): string[] {
  // `-f` is a RAW string field: unlike `-F` it never reads `@file` or coerces a number,
  // so a title that happens to start with `@` is sent as written. For `gh api graphql`
  // every field other than `query` is sent as a GraphQL variable.
  return [
    'api',
    'graphql',
    '-f',
    `query=${query}`,
    ...Object.entries(variables).flatMap(([name, value]) => ['-f', `${name}=${value}`]),
  ];
}
