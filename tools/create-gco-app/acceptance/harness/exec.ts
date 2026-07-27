/**
 * Subprocess execution + "did real work" assertions for the acceptance suite.
 *
 * `runCheck` runs a scaffolded project's check (a `package.json` script, a
 * `make` target, or an arbitrary command) and returns its exit code + output
 * WITHOUT throwing — Phases 2/3 assert on `exitCode` directly.
 *
 * `assertDidRealWork` implements the §6.4 no-op rule: a check that can exit 0
 * while doing nothing must prove it actually scanned/linted/tested something.
 */

import { spawn } from 'node:child_process';

/** Result of running a command — never throws on non-zero exit. */
export interface CommandResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
  /** Combined stdout+stderr in emission order — handy for grep-style asserts. */
  readonly output: string;
  /** True when the process was killed by the timeout. */
  readonly timedOut: boolean;
  /** The command + args, for failure messages. */
  readonly command: string;
  /**
   * The directory the process actually ran in.
   *
   * Load-bearing for any check whose correctness depends on WHERE it ran:
   * `drizzle-kit check` on an empty `migrations/` prints "Everything's fine"
   * and exits 0, so a positive that generated migrations in one tree and
   * checked another passes vacuously. `pnpm run` echoes only `$ <script>` —
   * never the package dir — so the directory is not recoverable from `output`.
   */
  readonly cwd: string;
}

export interface RunOptions {
  /** Working directory — almost always a scenario/copy project dir. */
  cwd: string;
  /** Milliseconds before the process is killed. Default 5 min. */
  timeout?: number;
  /** Extra environment variables merged over `process.env`. */
  env?: Record<string, string>;
}

/**
 * Spawn a command and resolve with its result. Never rejects on a non-zero
 * exit — callers (Phase 2/3) assert on `exitCode`. Rejects only on a spawn
 * error (binary genuinely missing — a harness/capability bug).
 */
export function runCommand(
  cmd: string,
  args: string[],
  opts: RunOptions,
): Promise<CommandResult> {
  const timeout = opts.timeout ?? 5 * 60_000;
  const display = `${cmd} ${args.join(' ')}`.trim();

  return new Promise((resolve, reject) => {
    let stdout = '';
    let stderr = '';
    let output = '';
    let timedOut = false;

    const child = spawn(cmd, args, {
      cwd: opts.cwd,
      env: { ...process.env, ...opts.env },
      shell: false,
    });

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, timeout);

    child.stdout?.on('data', (chunk: Buffer) => {
      const text = chunk.toString('utf-8');
      stdout += text;
      output += text;
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      const text = chunk.toString('utf-8');
      stderr += text;
      output += text;
    });

    child.on('error', (err) => {
      clearTimeout(timer);
      reject(
        new Error(
          `Failed to spawn "${display}" in ${opts.cwd}: ${err.message}`,
        ),
      );
    });

    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({
        exitCode: code ?? (timedOut ? 124 : 1),
        stdout,
        stderr,
        output,
        timedOut,
        command: display,
        cwd: opts.cwd,
      });
    });
  });
}

/**
 * Run a scaffolded project's `package.json` script via `pnpm run <script>`.
 * Phase 2 asserts `exitCode === 0`; Phase 3 asserts `exitCode !== 0`.
 *
 * Note: `pnpm run` on a missing script exits non-zero — a Phase-2 failure here
 * legitimately means "the template never emitted this script" (the §2 rule).
 */
export function runScript(
  projectDir: string,
  script: string,
  opts: Omit<RunOptions, 'cwd'> = {},
): Promise<CommandResult> {
  return runCommand('pnpm', ['run', script], { ...opts, cwd: projectDir });
}

/**
 * Run a `make` target inside a component directory (Go checks: `make quality`,
 * `make build`, `make fmt-check`, …).
 */
export function runMake(
  componentDir: string,
  target: string,
  opts: Omit<RunOptions, 'cwd'> = {},
): Promise<CommandResult> {
  return runCommand('make', [target], { ...opts, cwd: componentDir });
}

/**
 * Generic check runner. `kind` selects the invocation strategy:
 *  - `'script'` → `pnpm run <name>` in `dir`
 *  - `'make'`   → `make <name>` in `dir`
 *  - `'exec'`   → run `<name>` split on spaces as a raw command in `dir`
 *
 * This is the single entry point Phase 2/3 per-check tests should call so the
 * three invocation styles stay uniform.
 */
export function runCheck(
  dir: string,
  name: string,
  kind: 'script' | 'make' | 'exec' = 'script',
  opts: Omit<RunOptions, 'cwd'> = {},
): Promise<CommandResult> {
  if (kind === 'script') return runScript(dir, name, opts);
  if (kind === 'make') return runMake(dir, name, opts);
  const [bin, ...args] = name.split(/\s+/);
  if (!bin) throw new Error('runCheck("exec"): empty command');
  return runCommand(bin, args, { ...opts, cwd: dir });
}

// ─── §6.4 "did real work" assertions ─────────────────────────────────────────

/**
 * Assert a result both succeeded AND did real work. Throws an Error (which
 * vitest surfaces as a failure) when either condition fails.
 *
 * `realWorkProof` is a predicate over the result that returns `true` when the
 * check demonstrably acted on something — e.g. for a linter, that
 * files-linted > 0; for a test runner, that numTotalTests > 0. Phase-2 tests
 * supply the check-specific proof; this helper enforces the two-part contract.
 */
export function assertDidRealWork(
  result: CommandResult,
  realWorkProof: (r: CommandResult) => boolean,
  description: string,
): void {
  if (result.exitCode !== 0) {
    throw new Error(
      `${description}: expected exit 0 but got ${result.exitCode}.\n` +
        `  command: ${result.command}\n` +
        `  output:\n${indent(result.output)}`,
    );
  }
  if (!realWorkProof(result)) {
    throw new Error(
      `${description}: check exited 0 but did NO real work (§6.4 no-op rule).\n` +
        `  command: ${result.command}\n` +
        `  output:\n${indent(result.output)}`,
    );
  }
}

/**
 * Parse a vitest/Jest-style JSON reporter blob from a check's stdout and
 * return `numTotalTests`. Returns `0` when no parseable report is found — a
 * `0` is itself the §6.4 no-op signal for test runners.
 *
 * Accepts either a full-stdout JSON document or a single JSON line embedded in
 * mixed output (vitest `--reporter=json` to stdout).
 */
export function countTotalTests(result: CommandResult): number {
  const parsed = extractJson(result.stdout);
  if (parsed && typeof parsed === 'object' && 'numTotalTests' in parsed) {
    const n: unknown = parsed.numTotalTests;
    return typeof n === 'number' ? n : 0;
  }
  return 0;
}

/**
 * Best-effort JSON extraction from a tool's stdout. Handles three shapes:
 *  1. The WHOLE string is one JSON document (the common case for vitest /
 *     eslint `--reporter=json`, when the tool writes ONLY the report).
 *  2. ONE LINE of mixed output is a self-contained `{…}` JSON object
 *     (e.g. an npm-style "{"foo":42}\n" status line amid logs).
 *  3. The output is PRETTY-PRINTED JSON spanning multiple lines, possibly
 *     preceded/followed by other text — this is the playwright
 *     `--reporter=json` shape, which prints a multi-line indented document.
 *
 * For shape (3) we scan top-down for the first `{` and brace-balance
 * (respecting string literals and `\\`-escapes) to its matching `}`.
 *
 * Returns the parsed value or `undefined` when nothing parses. Used by the
 * §6.4 no-op assertions that read reporter output.
 */
export function extractJson(text: string): unknown {
  const trimmed = text.trim();
  // (1) whole-string JSON.
  try {
    return JSON.parse(trimmed);
  } catch {
    // fall through
  }
  // (2) bottom-up single-line JSON object.
  const lines = trimmed.split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]?.trim();
    if (line && line.startsWith('{') && line.endsWith('}')) {
      try {
        return JSON.parse(line);
      } catch {
        // keep scanning
      }
    }
  }
  // (3) brace-balanced extraction of a multi-line JSON document.
  const start = trimmed.indexOf('{');
  if (start >= 0) {
    let depth = 0;
    let inString = false;
    let escape = false;
    for (let i = start; i < trimmed.length; i++) {
      const ch = trimmed.charAt(i);
      if (inString) {
        if (escape) {
          escape = false;
        } else if (ch === '\\') {
          escape = true;
        } else if (ch === '"') {
          inString = false;
        }
        continue;
      }
      if (ch === '"') {
        inString = true;
        continue;
      }
      if (ch === '{') depth++;
      else if (ch === '}') {
        depth--;
        if (depth === 0) {
          try {
            return JSON.parse(trimmed.slice(start, i + 1));
          } catch {
            // not valid JSON despite matching braces — fall through
            break;
          }
        }
      }
    }
  }
  return undefined;
}

/** Indent a block of text for readable nested error output. */
function indent(text: string, prefix = '    '): string {
  return text
    .split('\n')
    .map((line) => prefix + line)
    .join('\n');
}
