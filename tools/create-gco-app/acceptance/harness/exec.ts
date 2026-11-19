/**
 * Subprocess execution + "did real work" assertions for the acceptance suite.
 *
 * `runCheck` runs a scaffolded project's check (a `package.json` script, a
 * `make` target, or an arbitrary command) and returns its exit code + output
 * WITHOUT throwing — the positive and negative phases assert on `exitCode` directly.
 *
 * `assertDidRealWork` implements the §6.4 no-op rule: a check that can exit 0
 * while doing nothing must prove it actually scanned/linted/tested something.
 *
 * Every spawn is `detached`, i.e. the leader of its OWN process group, and the
 * timeout path kills that whole group. See the section below for why that fixes
 * a hang rather than merely a leak.
 */

import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

// ─── Process-group ownership ─────────────────────────────────────────────────
//
// The suite's checks are trees, not single processes: `pnpm run lint:code` forks
// eslint, `make quality` forks golangci-lint, `docker compose` forks a CLI
// plugin. Without `detached` they all share the vitest worker's process group,
// and `child.kill()` on timeout kills only the direct child — orphaning the
// grandchild that was doing the actual work.
//
// That orphan is worse than a leak. Node's `'close'` fires when the child has
// exited AND its stdio pipes have closed; an orphaned grandchild inherits
// stdout, so it holds the pipe open, `'close'` never fires, the promise never
// settles, and the test hangs to the 15-minute `testTimeout`. Killing the whole
// group closes the pipe, so the promise settles with `timedOut: true`.

/**
 * PIDs of live children, each the leader of its own process group.
 *
 * Pruned on `'close'` AND `'error'`, and only populated when `child.pid` is
 * defined (the spawn-error path leaves it undefined). Both halves are
 * load-bearing: a group id stays reserved only while the group is non-empty, so
 * a set holding exited pids would let the reapers below signal a RECYCLED pgid
 * — killing unrelated process groups on the developer's machine.
 */
const liveGroupLeaders = new Set<number>();

/**
 * Signal a child's whole process group. Returns whether the signal was
 * delivered; `false` means the group had already exited (`ESRCH`).
 *
 * The `try/catch` is not defensive padding. `process.kill(-pid, …)` throws
 * `ESRCH` the moment the group is gone, and the timeout callback in
 * `runCommand` runs OUTSIDE the Promise executor's try scope — so an escaping
 * throw becomes an uncaught exception and takes the vitest worker down with it.
 *
 * Exported for `exec.unit.test.ts`, which proves the already-exited case.
 */
export function killProcessGroup(
  pid: number,
  signal: NodeJS.Signals = 'SIGKILL',
): boolean {
  try {
    process.kill(-pid, signal);
    return true;
  } catch {
    // ESRCH — the group is already gone, which is the outcome we wanted.
    return false;
  }
}

/**
 * Kill every live child process group and forget them. Returns how many groups
 * were still alive.
 *
 * Called from `harness/setup.ts`'s `afterAll`, from the signal handlers, and
 * from the `'exit'` handler below.
 */
export function reapChildProcessGroups(
  signal: NodeJS.Signals = 'SIGKILL',
): number {
  let reaped = 0;
  for (const pid of liveGroupLeaders) {
    if (killProcessGroup(pid, signal)) reaped++;
  }
  liveGroupLeaders.clear();
  return reaped;
}

/** Snapshot of the live group leaders — for `exec.unit.test.ts`'s prune row. */
export function liveProcessGroupPids(): readonly number[] {
  return [...liveGroupLeaders];
}

/**
 * Enrol a process group this module did not spawn, so the reapers above cover
 * it too.
 *
 * `runCommand` owns every child it starts, but a LONG-RUNNING server — the
 * `wrangler dev` boot probe in `worker-boot.ts` — cannot go through it: that
 * helper resolves on `'close'`, and a server that never closes would only ever
 * come back as a timeout. Such a child kills itself in a `finally`, which is
 * enough for the happy path and for a failed assertion, and is exactly nothing
 * on SIGINT, on a vitest crash, or on an OOM. Registering it here is what stops
 * an aborted run from leaving a Worker holding a port.
 *
 * Pair every call with `untrackProcessGroup`. Both are idempotent.
 */
export function trackProcessGroup(pid: number): void {
  liveGroupLeaders.add(pid);
}

/** Forget a group enrolled by `trackProcessGroup` (idempotent). */
export function untrackProcessGroup(pid: number): void {
  liveGroupLeaders.delete(pid);
}

/**
 * Reap on SIGINT/SIGTERM, then re-raise so the normal shutdown still happens.
 *
 * `detached` insulates children from a terminal Ctrl-C (they are in a different
 * process group), and `afterAll` does not run on a signal — so without this an
 * aborted run leaks every child it had spawned.
 *
 * The handler removes ONLY ITSELF before re-raising. `removeAllListeners` would
 * strand vitest's own shutdown handler, turning an abort into a hard kill that
 * skips the suite's temp-dir cleanup.
 */
function installSignalReaper(signal: 'SIGINT' | 'SIGTERM'): void {
  const handler = (): void => {
    reapChildProcessGroups();
    process.off(signal, handler);
    process.kill(process.pid, signal);
  };
  process.on(signal, handler);
}

installSignalReaper('SIGINT');
installSignalReaper('SIGTERM');

// `afterAll` does not run on a crash or an OOM, and after `detached` a crashed
// fork leaks EVERY child rather than some. Only synchronous work is legal in an
// `'exit'` handler; `process.kill` qualifies.
process.on('exit', () => {
  reapChildProcessGroups();
});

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
  /** Variables removed from the child's environment, after `env` is merged. */
  unsetEnv?: (name: string) => boolean;
}

/**
 * Spawn a command and resolve with its result. Never rejects on a non-zero
 * exit — callers (positive/negative) assert on `exitCode`. Rejects only on a spawn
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
      env: Object.fromEntries(
        Object.entries({ ...process.env, ...opts.env }).filter(([name]) => !(opts.unsetEnv?.(name) ?? false)),
      ),
      shell: false,
      // Own process group, so the timeout below can take the whole tree — not
      // just `pnpm`/`make` — and the stdout pipe actually closes.
      detached: true,
      // No stdin. Nothing in the suite writes to a child, and Node's default is
      // a pipe nobody ever ends: a command stopping at a prompt then waits for
      // input that never comes and the row reports only its timeout
      // (gco-devkit#1272). `'ignore'` is /dev/null, so every reader in the
      // tree — the direct child and anything it forks — sees EOF at once and
      // fails with its own message, as it does in CI.
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    // Captured once: `child.pid` is undefined only on the spawn-error path, and
    // reading it here keeps the add and the two prunes talking about the same
    // value.
    const { pid } = child;
    if (pid !== undefined) liveGroupLeaders.add(pid);

    /** Prune the live set. Idempotent — `'error'` and `'close'` can both fire. */
    const forget = (): void => {
      if (pid !== undefined) liveGroupLeaders.delete(pid);
    };

    const timer = setTimeout(() => {
      timedOut = true;
      if (pid === undefined) {
        child.kill('SIGKILL');
        return;
      }
      // Guarded: an ESRCH here would escape the executor's try scope.
      killProcessGroup(pid);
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
      forget();
      reject(
        new Error(
          `Failed to spawn "${display}" in ${opts.cwd}: ${err.message}`,
        ),
      );
    });

    child.on('close', (code) => {
      clearTimeout(timer);
      forget();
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
 * The positive phase asserts `exitCode === 0`; the negative phase asserts `exitCode !== 0`.
 *
 * Note: `pnpm run` on a missing script exits non-zero — a positive failure here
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
 * This is the single entry point positive/negative per-check tests should call so the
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
 * files-linted > 0; for a test runner, that numTotalTests > 0. Positive tests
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

/** A vitest run whose JSON report was read from the output file it named. */
export interface VitestJsonResult extends CommandResult {
  /** The report file's text; empty when vitest wrote none. */
  readonly report: string;
}

/**
 * The `pnpm` argv for a vitest run that writes its JSON report to `reportFile`.
 *
 * Vitest 5's JSON reporter prints nothing to stdout: without an output file it
 * writes `<root>/.vitest/json/output.json`, inside the scaffold under test. A
 * named file outside the project keeps shared scaffolds unwritten and gives the
 * counters one place to read.
 */
export function vitestJsonArgs(vitestArgs: readonly string[], reportFile: string): string[] {
  return ['exec', 'vitest', ...vitestArgs, '--reporter=json', `--outputFile.json=${reportFile}`];
}

/**
 * Run `pnpm exec vitest <vitestArgs>` with a JSON report written to a private
 * temporary file, and return the result with that report attached. Pass the
 * result to `countTotalTests` / `countTestsForFile`.
 */
export async function runVitestJson(
  vitestArgs: readonly string[],
  opts: RunOptions,
): Promise<VitestJsonResult> {
  const dir = await mkdtemp(path.join(tmpdir(), 'gco-vitest-report-'));
  try {
    const reportFile = path.join(dir, 'report.json');
    const result = await runCommand('pnpm', vitestJsonArgs(vitestArgs, reportFile), opts);
    const report = await readFile(reportFile, 'utf-8').catch(() => '');
    return { ...result, report };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/**
 * The text a test runner's JSON report lives in: the report file a
 * `runVitestJson` run named, else stdout (Jest `--json` prints the report).
 */
export function jsonReportText(result: CommandResult | VitestJsonResult): string {
  return 'report' in result ? result.report : result.stdout;
}

/**
 * Parse a vitest/Jest-style JSON report and return `numTotalTests`. Returns `0`
 * when no parseable report is found — a `0` is itself the §6.4 no-op signal for
 * test runners.
 *
 * Reads the report file of a `runVitestJson` result, or stdout otherwise (a
 * full-stdout JSON document or a single JSON line embedded in mixed output).
 */
export function countTotalTests(result: CommandResult | VitestJsonResult): number {
  const parsed = extractJson(jsonReportText(result));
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
