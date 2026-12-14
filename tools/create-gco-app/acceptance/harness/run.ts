/**
 * run (full-execution) helpers — the "did real work" parsers for the
 * execution-tier checks, plus the scenario→check matrix.
 *
 * The run tier runs the positive and negative phases for every check tagged run. A check that
 * exits 0 having scanned/linted/tested NOTHING is a false pass — every run no-op
 * proof must therefore parse the check's own reporter output and prove a
 * concrete denominator > 0:
 *
 *  - lint  (`eslint`/`stylelint`/`golangci-lint`) — files-linted > 0.
 *  - test  (`vitest`/Playwright)                  — numTotalTests > 0.
 *  - codegen-check                                — generated dir non-empty.
 *  - `bundle-size:check`                          — reported size > 0.
 *  - `semgrep`                                    — files were scanned.
 *  - `scan:osv` (licence half)                    — a licence summary
 *    table was produced, i.e. deps.dev actually resolved licences.
 *
 * The parsers here are intentionally tolerant: the checks emit human-readable
 * output AND (where asked) a JSON reporter; each parser tries the structured
 * form first and falls back to a text scan. A parser that returns `0` is itself
 * the no-op signal — the caller asserts `> 0`.
 */

import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import type { CommandResult, VitestJsonResult } from './exec.js';
import { extractJson, jsonReportText } from './exec.js';
import { parseProjectLockfile } from './pnpm-lockfile-document.js';
import type { Scenario } from '../scenarios.js';
import { isHttpWorker, type WorkerRole } from '../../src/engine/template.js';

// ─── Path conventions (mirror the scaffolder) ────────────────────────────────

/** Project-relative directory of a website component. */
export function websiteDir(name: string): string {
  return `website/${name}`;
}
/** Project-relative directory of a worker component. */
export function workerDir(name: string): string {
  return `edge/workers/${name}`;
}
/** Project-relative directory of a Go component. */
export function goDir(name: string): string {
  return `server/${name}`;
}
/** Project-relative directory of a D1 database package. */
export function d1Dir(name: string): string {
  return `edge/d1/${name}`;
}
/** Project-relative directory of a mobile (Expo/React Native) component. */
export function mobileDir(name: string): string {
  return `mobile/${name}`;
}

// ─── no-op proof: lint ───────────────────────────────────────────────────────

/**
 * Count the files an `eslint`/`stylelint` run inspected. eslint's default
 * formatter prints one path header per file with findings, but a CLEAN run
 * prints nothing — so for a clean positive we cannot read file count from the
 * default formatter. Instead a run lint positive runs with `--format json`,
 * which emits one array element PER LINTED FILE regardless of findings; this
 * parser reads that array length.
 *
 * Returns 0 when no JSON report is found (the no-op signal).
 */
export function countEslintFiles(result: CommandResult): number {
  // eslint json: [{ filePath, messages, ... }, ...] — one per linted file.
  return extractJsonArray(result.output).filter(
    (e) => e && typeof e === 'object' && 'filePath' in e,
  ).length;
}

/**
 * Count the messages one rule reported in an `eslint --format json` run, across
 * every linted file. Pair it with {@link countEslintFiles}: a run that crashed
 * or linted nothing also reports 0.
 */
export function countEslintRule(result: CommandResult, ruleId: string): number {
  return extractJsonArray(result.output)
    .flatMap((e) =>
      e && typeof e === 'object' && Array.isArray((e as { messages?: unknown }).messages)
        ? ((e as { messages: { ruleId?: unknown }[] }).messages)
        : [],
    )
    .filter((m) => m.ruleId === ruleId).length;
}

/**
 * Count files a `stylelint --formatter json` run inspected. stylelint's JSON
 * formatter emits `[{ source, warnings, ... }, ...]` — one entry per linted
 * file. The report can arrive on stdout OR stderr depending on the stylelint
 * version, so this scans the COMBINED output. Returns 0 when no report.
 */
export function countStylelintFiles(result: CommandResult): number {
  return extractJsonArray(result.output).filter(
    (e) => e && typeof e === 'object' && 'source' in e,
  ).length;
}

/** One problem from a `stylelint --formatter json` report, with the file it is in. */
export interface StylelintWarning {
  readonly source: string;
  readonly line: number;
  readonly rule: string;
  readonly text: string;
}

/**
 * Every problem a `stylelint --formatter json` run reported, flattened across
 * files. Reads the COMBINED output, as {@link countStylelintFiles} does: stylelint
 * 17 writes the report to stderr. A disable comment stylelint grades
 * (`reportDescriptionlessDisables`, `reportNeedlessDisables`) is reported here
 * too, under the rule `--report-descriptionless-disables` / `--report-needless-disables`.
 */
export function stylelintWarnings(result: CommandResult): StylelintWarning[] {
  return extractJsonArray(result.output).flatMap((entry) => {
    if (!entry || typeof entry !== 'object') return [];
    const { source, warnings } = entry as { source?: unknown; warnings?: unknown };
    if (typeof source !== 'string' || !Array.isArray(warnings)) return [];
    return (warnings as { line?: unknown; rule?: unknown; text?: unknown }[]).map((w) => ({
      source,
      line: typeof w.line === 'number' ? w.line : 0,
      rule: typeof w.rule === 'string' ? w.rule : '',
      text: typeof w.text === 'string' ? w.text : '',
    }));
  });
}

/**
 * A failure message for a `lint:css --formatter json` run. It names the exit
 * code, the files graded, every problem, and each entry's `invalidOptionWarnings`
 * and `parseErrors`, with sources relative to the directory the run was in (the
 * website). The raw report is one long line that vitest truncates before the
 * rule that fired.
 *
 * When the report holds no file or no problem, stylelint may never have graded
 * anything: a config error (exit 78), a crash, a missing script, or a report
 * the reader refused. Their cause is outside the report, so the output there,
 * less pnpm's `$` echo, is added, cut to `max` characters by {@link headAndTail}.
 */
export function lintCssDigest(result: CommandResult, max = 1500): string {
  const span = jsonArraySpan(result.output);
  const relative = (source: string): string => {
    for (const root of [result.cwd, `/private${result.cwd}`]) {
      if (source.startsWith(`${root}/`)) return source.slice(root.length + 1);
    }
    return source;
  };
  const notes = (key: 'invalidOptionWarnings' | 'parseErrors') =>
    (span?.value ?? []).flatMap((entry) => {
      if (!entry || typeof entry !== 'object') return [];
      const { source } = entry as { source?: unknown };
      const list = (entry as Record<string, unknown>)[key];
      if (!Array.isArray(list)) return [];
      return (list as { text?: unknown }[]).map((n) => ({
        ...(typeof source === 'string' ? { source: relative(source) } : {}),
        text: typeof n?.text === 'string' ? n.text : JSON.stringify(n),
      }));
    });
  const files = countStylelintFiles(result);
  const problems = stylelintWarnings(result).map((w) => ({ ...w, source: relative(w.source) }));
  const invalidOptions = notes('invalidOptionWarnings');
  const parseErrors = notes('parseErrors');
  let digest = `exit ${result.exitCode}, files ${files}, problems ${JSON.stringify(problems)}`;
  if (invalidOptions.length > 0) digest += `, invalid options ${JSON.stringify(invalidOptions)}`;
  if (parseErrors.length > 0) digest += `, parse errors ${JSON.stringify(parseErrors)}`;
  if (files === 0 || problems.length === 0) {
    const outside = span
      ? `${result.output.slice(0, span.start)}\n${result.output.slice(span.end)}`
      : result.output;
    const text = withoutCommandEcho(outside).trim();
    digest += `\noutput outside the report:\n${text === '' ? '(none)' : headAndTail(text, max)}`;
  }
  return digest;
}

/**
 * Extract the first top-level JSON ARRAY embedded anywhere in a (possibly
 * multi-line, mixed) text blob — the shape eslint / stylelint `--format json`
 * emit. Scans for a balanced `[ … ]` (bracket-depth aware, string-literal
 * aware) and parses it. Returns `[]` when none is found.
 */
function extractJsonArray(text: string): unknown[] {
  return jsonArraySpan(text)?.value ?? [];
}

/**
 * The first top-level JSON array in `text`, as {@link extractJsonArray} finds
 * it, with where it starts and where it ends (exclusive). `undefined` when the
 * first `[` opens no parseable array: then nothing in `text` is the report.
 */
function jsonArraySpan(text: string): { start: number; end: number; value: unknown[] } | undefined {
  const start = text.indexOf('[');
  if (start === -1) return undefined;
  let depth = 0;
  let inStr = false;
  let escaped = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (inStr) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') inStr = true;
    else if (ch === '[') depth++;
    else if (ch === ']') {
      depth--;
      if (depth === 0) {
        try {
          const parsed: unknown = JSON.parse(text.slice(start, i + 1));
          return Array.isArray(parsed) ? { start, end: i + 1, value: parsed } : undefined;
        } catch {
          return undefined;
        }
      }
    }
  }
  return undefined;
}

/**
 * Count the files a `svelte-check` (the scaffolded `lint:svelte`) run
 * type-checked — the "did real work" denominator for the Svelte island
 * type gate.
 *
 * BOTH shapes must be handled, and the reason is not TTY-ness, as this comment
 * previously claimed. svelte-check ≥4.7.0's `getOutputFormat` returns `machine`
 * when `process.env.CLAUDECODE === '1'` and `human-verbose` otherwise — so the
 * shape depends on **who runs the suite**, not on how its stdout is attached.
 * Under an agent harness it emits:
 *   `<ms> COMPLETED <files> FILES <errors> ERRORS <warnings> WARNINGS <n> FILES_WITH_PROBLEMS`
 * and in CI, the human summary (`... in N files`). Anything asserting on one
 * shape's prose reports on its caller instead of on the scaffold.
 *
 * The `<files>` figure is the total number of files svelte-check inspected.
 * Returns 0 when neither form is present — itself the no-op signal
 * (svelte-check inspected nothing).
 */
export function countSvelteCheckFiles(result: CommandResult): number {
  const machine = /COMPLETED\s+(\d+)\s+FILES\b/i.exec(result.output);
  if (machine?.[1]) {
    const n = Number.parseInt(machine[1], 10);
    if (Number.isFinite(n)) return n;
  }
  const human = /\bin\s+(\d+)\s+files?\b/i.exec(result.output);
  if (human?.[1]) {
    const n = Number.parseInt(human[1], 10);
    if (Number.isFinite(n)) return n;
  }
  return 0;
}

/**
 * Count the Go files / packages a `golangci-lint run` inspected. golangci-lint
 * does not print a per-file inventory on a clean run; its `--out-format json`
 * (or `json` output) carries a `Report.Linters` block but not a file count.
 * The reliable, formatter-independent denominator is "the component has ≥1
 * `.go` source" — see `countGoSources` in `build.ts`. This helper instead proves
 * the lint *ran* by detecting golangci-lint's own banner / summary in output.
 */
export function golangciLintRan(result: CommandResult): boolean {
  return /golangci-lint|0 issues|level=|\bissues?\b/i.test(result.output);
}

// ─── no-op proof: test runners ───────────────────────────────────────────────

// NOTE (mobile/Jest): the `numTotalTests` denominator for Jest is read by
// the SAME `countTotalTests` (in `exec.ts`) the Vitest checks use — both runners
// expose a top-level `numTotalTests` in their `--json` / `--reporter=json`
// output, and `extractJson` finds the report as the first balanced `{…}` on
// stdout (Jest writes its human summary + coverage table to stderr, so stdout is
// the clean JSON document). Verified against `jest --json` on the mobile scaffold
// in `run-mobile-checks`. No Jest-specific counter is therefore needed.

/**
 * Count the tests a SPECIFIC test file contributed to a vitest/Jest JSON
 * reporter run. Unlike `countTotalTests` (a suite-wide `numTotalTests`), this
 * attributes the count to the one file whose reported path ends with
 * `fileSuffix`.
 *
 * This is the no-op proof for a check whose vacuity hides INSIDE an
 * otherwise-green suite: a suite-wide `numTotalTests > 0` stays true even when
 * one file is silently never collected. The `.svelte` island's co-located unit
 * test is exactly that case — if `@testing-library/svelte` / the vitest svelte
 * plugin stops picking up `.svelte` component tests, the suite still reports
 * dozens of tests while the island test contributes zero. Reads
 * `testResults[].name` (absolute path) + `assertionResults[]`. Returns 0 when
 * the file is absent from the report (not collected — the no-op signal).
 */
export function countTestsForFile(
  result: CommandResult | VitestJsonResult,
  fileSuffix: string,
): number {
  const parsed = extractJson(jsonReportText(result));
  if (!parsed || typeof parsed !== 'object') return 0;
  const testResults = (parsed as { testResults?: unknown }).testResults;
  if (!Array.isArray(testResults)) return 0;
  let count = 0;
  for (const entry of testResults) {
    if (!entry || typeof entry !== 'object') continue;
    const name = (entry as { name?: unknown }).name;
    if (typeof name !== 'string') continue;
    if (!name.replace(/\\/g, '/').endsWith(fileSuffix)) continue;
    const assertions = (entry as { assertionResults?: unknown })
      .assertionResults;
    if (Array.isArray(assertions)) count += assertions.length;
  }
  return count;
}

/**
 * The failure messages of the vitest test titled `title`, joined, when the
 * JSON report shows it failed; `undefined` when it passed, was skipped, is
 * absent, or no report parses. A probe proves a named test fails, and the
 * report lists that title, timestamps and durations whatever the outcome, so
 * a substring check on the raw report cannot.
 */
export function vitestTestFailure(
  result: CommandResult | VitestJsonResult,
  title: string,
): string | undefined {
  const parsed = extractJson(jsonReportText(result));
  if (!parsed || typeof parsed !== 'object') return undefined;
  const testResults = (parsed as { testResults?: unknown }).testResults;
  if (!Array.isArray(testResults)) return undefined;
  for (const entry of testResults) {
    if (!entry || typeof entry !== 'object') continue;
    const assertions = (entry as { assertionResults?: unknown }).assertionResults;
    if (!Array.isArray(assertions)) continue;
    for (const assertion of assertions) {
      if (!assertion || typeof assertion !== 'object') continue;
      const { title: name, status, failureMessages } = assertion as {
        title?: unknown;
        status?: unknown;
        failureMessages?: unknown;
      };
      if (name !== title || status !== 'failed') continue;
      return Array.isArray(failureMessages) ? failureMessages.join('\n') : '';
    }
  }
  return undefined;
}

/**
 * Each test of the one file whose reported path ends with `fileSuffix`, its
 * title mapped to its status (`passed`, `failed`, `skipped`…), from a vitest
 * JSON report. Empty when the file is absent or no report parses. A file whose
 * tests depend on what the project ships registers a different set per shape,
 * and this is what names the set that ran, where a count could not.
 */
export function vitestTestStatuses(
  result: CommandResult | VitestJsonResult,
  fileSuffix: string,
): Record<string, string> {
  const statuses: Record<string, string> = {};
  const parsed = extractJson(jsonReportText(result));
  if (!parsed || typeof parsed !== 'object') return statuses;
  const testResults = (parsed as { testResults?: unknown }).testResults;
  if (!Array.isArray(testResults)) return statuses;
  for (const entry of testResults) {
    if (!entry || typeof entry !== 'object') continue;
    const name = (entry as { name?: unknown }).name;
    if (typeof name !== 'string' || !name.replace(/\\/g, '/').endsWith(fileSuffix)) continue;
    const assertions = (entry as { assertionResults?: unknown }).assertionResults;
    if (!Array.isArray(assertions)) continue;
    for (const assertion of assertions) {
      if (!assertion || typeof assertion !== 'object') continue;
      const { title, status } = assertion as { title?: unknown; status?: unknown };
      if (typeof title === 'string' && typeof status === 'string') statuses[title] = status;
    }
  }
  return statuses;
}

/**
 * Count `@smoke`-tagged Playwright tests from a Playwright JSON report. The
 * F7 bug was `test:e2e:smoke` matching ZERO tests because no `@smoke` tag
 * existed; this counts the tests Playwright actually SELECTED (every suite/spec
 * in the JSON report after the `--grep @smoke` filter). Returns 0 when no
 * report parses.
 */
export function countPlaywrightTests(result: CommandResult): number {
  // Playwright's JSON reporter has moved its report between stdout and stderr
  // across releases. `output` preserves their emission order, so it is the
  // only stream that reliably contains the report from the live smoke run.
  const parsed = extractPlaywrightReport(result.output);
  if (!parsed || typeof parsed !== 'object') return 0;
  // Playwright JSON: { suites: [ { specs: [ { tests: [...] } ], suites:[...] } ] }
  let count = 0;
  const walkSuites = (suites: unknown): void => {
    if (!Array.isArray(suites)) return;
    for (const suite of suites) {
      if (!suite || typeof suite !== 'object') continue;
      const specs = (suite as { specs?: unknown }).specs;
      if (Array.isArray(specs)) {
        for (const spec of specs) {
          if (!spec || typeof spec !== 'object') continue;
          const tests = (spec as { tests?: unknown }).tests;
          if (Array.isArray(tests)) count += tests.length;
        }
      }
      walkSuites((suite as { suites?: unknown }).suites);
    }
  };
  walkSuites((parsed as { suites?: unknown }).suites);
  // Some Playwright versions also expose `stats.expected` — use it as a floor.
  const stats = (parsed as { stats?: unknown }).stats;
  if (count === 0 && stats && typeof stats === 'object') {
    const expected = (stats as { expected?: unknown }).expected;
    if (typeof expected === 'number') count = expected;
  }
  return count;
}

/**
 * Return whether a named Playwright spec has a failed attempt in its JSON
 * report. Used by the live negative to prove that the intentionally broken
 * worker health probe — rather than startup or runner fallout — caused red.
 */
export function playwrightTestFailed(
  result: CommandResult,
  title: string,
): boolean {
  const parsed = extractPlaywrightReport(result.output);
  if (!parsed || typeof parsed !== 'object') return false;

  const walkSuites = (suites: unknown): boolean => {
    if (!Array.isArray(suites)) return false;
    for (const suite of suites) {
      if (!suite || typeof suite !== 'object') continue;
      const specs = (suite as { specs?: unknown }).specs;
      if (Array.isArray(specs)) {
        for (const spec of specs) {
          if (!spec || typeof spec !== 'object') continue;
          if ((spec as { title?: unknown }).title !== title) continue;
          const tests = (spec as { tests?: unknown }).tests;
          if (!Array.isArray(tests)) continue;
          for (const test of tests) {
            if (!test || typeof test !== 'object') continue;
            const results = (test as { results?: unknown }).results;
            if (
              Array.isArray(results) &&
              results.some(
                (attempt) =>
                  attempt &&
                  typeof attempt === 'object' &&
                  (attempt as { status?: unknown }).status === 'failed',
              )
            ) {
              return true;
            }
          }
        }
      }
      if (walkSuites((suite as { suites?: unknown }).suites)) return true;
    }
    return false;
  };

  return walkSuites((parsed as { suites?: unknown }).suites);
}

/** One unexpected test from a Playwright JSON report. */
export interface PlaywrightFailure {
  readonly title: string;
  /** The Playwright project (browser/device) the test ran under. */
  readonly project: string;
  /** First non-empty line of the last attempt's error, ANSI stripped. */
  readonly error: string;
}

/** One test of a Playwright JSON report: a spec in one project. */
export interface PlaywrightTestRecord {
  /** The spec's file, relative to the config's test directory. */
  readonly file: string;
  /** The spec's own title, without its describe titles. */
  readonly title: string;
  readonly project: string;
  /** Playwright's verdict: `expected`, `unexpected`, `flaky` or `skipped`. */
  readonly outcome: string;
  /** The last attempt's status, `passed` among them; absent under `--list`, which runs nothing. */
  readonly lastStatus?: string;
  /**
   * The first failed attempt's status and error, ANSI stripped, its lines joined by ` / ` and ended where the pointer
   * to the code begins; a long one keeps its start and end. It starts with the bare test-timeout line when a later
   * error was chosen over it, and ends with ` @ <file>:<line>` when the error has a location. What a flaky test's
   * passing retry hides. Absent when no attempt failed.
   */
  readonly firstFailure?: string;
}

/**
 * An error longer than this many lines keeps its first {@link FAILURE_HEAD_LINES} and last {@link FAILURE_TAIL_LINES}
 * in {@link PlaywrightTestRecord.firstFailure}: the start says what failed, the end of a call log its latest state.
 * The cap counts the chosen error's lines only; a bare test-timeout line put in front comes on top.
 */
const FAILURE_MAX_LINES = 30;
const FAILURE_HEAD_LINES = 20;
const FAILURE_TAIL_LINES = 10;
/** Each kept line is cut to this many characters: an element preview or a received value can run long. */
const FAILURE_LINE_CHARS = 300;

/**
 * Playwright's own message for a test, hook or fixture that ran past the test timeout (`Test timeout of 2000ms
 * exceeded while running "beforeEach" hook.`): it names no action, so another error says more.
 */
const BARE_TEST_TIMEOUT = /^Test timeout of \d+ms exceeded/;
/**
 * Where an error's message ends and Playwright's pointer to the code begins: the code frame's first numbered source
 * line (`> 1 |` when the failing call is on the file's first line), or the `at <file>:<line>` it prints for a call made
 * from another file (a helper, a page object).
 */
const CODE_LINE = /^(>\s*)?\d+\s*\||^at \S+:\d+/;

/** The non-empty lines of a Playwright error message, trimmed and ANSI stripped. */
function errorLines(message: unknown): string[] {
  if (typeof message !== 'string') return [];
  return message
    .replace(/\u001b\[[0-9;]*m/g, '')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

/**
 * An error's message lines, ended at its first {@link CODE_LINE}, each cut at {@link FAILURE_LINE_CHARS}; past
 * {@link FAILURE_MAX_LINES} lines, the first and last ones around one `… (N lines) …` marker.
 */
function failureLines(lines: readonly string[]): string[] {
  const end = lines.findIndex((line) => CODE_LINE.test(line));
  const message = (end === -1 ? lines : lines.slice(0, end)).map((line) =>
    line.length > FAILURE_LINE_CHARS ? `${line.slice(0, FAILURE_LINE_CHARS)}…` : line,
  );
  if (message.length <= FAILURE_MAX_LINES) return message;
  const cut = message.length - FAILURE_HEAD_LINES - FAILURE_TAIL_LINES;
  return [...message.slice(0, FAILURE_HEAD_LINES), `… (${cut} line${cut === 1 ? '' : 's'}) …`, ...message.slice(-FAILURE_TAIL_LINES)];
}

/** One entry of an attempt's `errors`: its message and where the failing call is. */
interface AttemptError {
  readonly message?: unknown;
  readonly location?: { readonly file?: unknown; readonly line?: unknown };
}

/**
 * The error that says most about an attempt, as `firstFailure` text after its status. Playwright's report lists every
 * error in `errors`, with `error` its first: on a timeout that first one is the bare test-timeout line and the pending
 * action's own error (`Error: locator.click: ...`, its call log) comes after it, so the first entry that is not a bare
 * timeout wins, the bare one's first line kept ahead of it for the hook or fixture and the budget it names. `error`
 * alone is read when `errors` is absent or empty. The chosen entry's location follows as ` @ <file>:<line>`, `file`
 * relative to the report's `rootDir`: it tells apart two calls whose messages read the same.
 */
function attemptErrorText(attempt: { error?: AttemptError; errors?: unknown }, rootDir: string | undefined): string {
  const listed = Array.isArray(attempt.errors) && attempt.errors.length > 0 ? attempt.errors : [attempt.error];
  const entries = listed
    .map((entry) => ({ entry: (entry ?? {}) as AttemptError, lines: errorLines((entry as AttemptError | undefined)?.message) }))
    .filter(({ lines }) => lines.length > 0);
  const isBare = ({ lines }: { lines: string[] }): boolean => BARE_TEST_TIMEOUT.test(lines[0]!);
  const telling = entries.find((candidate) => !isBare(candidate));
  const bare = telling === undefined ? undefined : entries.find(isBare);
  const chosen = telling ?? entries[0];
  if (chosen === undefined) return '(no error message)';
  const lines = [...(bare === undefined ? [] : [bare.lines[0]!]), ...failureLines(chosen.lines)];
  const { file, line } = chosen.entry.location ?? {};
  const where =
    typeof file === 'string' && typeof line === 'number'
      ? ` @ ${rootDir !== undefined && file.startsWith(`${rootDir}/`) ? file.slice(rootDir.length + 1) : file}:${line}`
      : '';
  return `${lines.join(' / ')}${where}`;
}

/**
 * The first attempt in `results` that neither passed nor was skipped, as `<status>: <its error>` (`attemptErrorText`).
 * `undefined` when no attempt failed.
 */
function firstFailure(results: unknown, rootDir: string | undefined): string | undefined {
  if (!Array.isArray(results)) return undefined;
  for (const attempt of results) {
    if (!attempt || typeof attempt !== 'object') continue;
    const { status } = attempt as { status?: unknown };
    if (typeof status !== 'string' || status === 'passed' || status === 'skipped') continue;
    return `${status}: ${attemptErrorText(attempt as { error?: AttemptError; errors?: unknown }, rootDir)}`;
  }
  return undefined;
}

/**
 * Every test in a Playwright JSON report, by file, title and project, with its verdict and last attempt's status.
 * A row requiring named tests reads them here: `--list` proves them selected, a run proves them passed in each
 * project. Returns `[]` when no Playwright report parses.
 */
export function playwrightTests(result: CommandResult): PlaywrightTestRecord[] {
  const parsed = extractPlaywrightReport(result.output);
  if (!parsed) return [];
  const records: PlaywrightTestRecord[] = [];
  const text = (value: unknown, fallback: string): string => (typeof value === 'string' ? value : fallback);
  const configRoot = (parsed['config'] as { rootDir?: unknown } | undefined)?.rootDir;
  const rootDir = typeof configRoot === 'string' ? configRoot : undefined;
  const walkSuites = (suites: unknown): void => {
    if (!Array.isArray(suites)) return;
    for (const suite of suites) {
      if (!suite || typeof suite !== 'object') continue;
      const specs = (suite as { specs?: unknown }).specs;
      if (Array.isArray(specs)) {
        for (const spec of specs) {
          if (!spec || typeof spec !== 'object') continue;
          const { file, title, tests } = spec as { file?: unknown; title?: unknown; tests?: unknown };
          if (!Array.isArray(tests)) continue;
          for (const test of tests) {
            if (!test || typeof test !== 'object') continue;
            const { projectName, status, results } = test as {
              projectName?: unknown;
              status?: unknown;
              results?: unknown;
            };
            const last: unknown = Array.isArray(results) ? results.at(-1) : undefined;
            const lastStatus =
              last && typeof last === 'object' ? (last as { status?: unknown }).status : undefined;
            const failure = firstFailure(results, rootDir);
            records.push({
              file: text(file, '(no file)').replace(/\\/g, '/'),
              title: text(title, '(untitled)'),
              project: text(projectName, '(no project)'),
              outcome: text(status, '(no status)'),
              ...(typeof lastStatus === 'string' ? { lastStatus } : {}),
              ...(failure === undefined ? {} : { firstFailure: failure }),
            });
          }
        }
      }
      walkSuites((suite as { suites?: unknown }).suites);
    }
  };
  walkSuites(parsed['suites']);
  return records;
}

/**
 * Name every unexpected test in a Playwright JSON report: title, project and
 * the first line of its last attempt's error. The live smoke row puts these in
 * its failure message, because the report is one long line and a tail of the
 * stream never reaches the failure (gco-devkit#552). Tests Playwright counts as
 * expected, flaky or skipped are left out: they do not fail the run. Returns
 * `[]` when no Playwright report parses.
 */
export function playwrightFailures(result: CommandResult): PlaywrightFailure[] {
  const parsed = extractPlaywrightReport(result.output);
  if (!parsed) return [];
  const failures: PlaywrightFailure[] = [];
  const firstLine = (message: unknown): string => errorLines(message)[0] ?? '(no error message)';
  const walkSuites = (suites: unknown): void => {
    if (!Array.isArray(suites)) return;
    for (const suite of suites) {
      if (!suite || typeof suite !== 'object') continue;
      const specs = (suite as { specs?: unknown }).specs;
      if (Array.isArray(specs)) {
        for (const spec of specs) {
          if (!spec || typeof spec !== 'object') continue;
          const specTitle = (spec as { title?: unknown }).title;
          const title = typeof specTitle === 'string' ? specTitle : '(untitled)';
          const tests = (spec as { tests?: unknown }).tests;
          if (!Array.isArray(tests)) continue;
          for (const test of tests) {
            if (!test || typeof test !== 'object') continue;
            if ((test as { status?: unknown }).status !== 'unexpected') continue;
            const results = (test as { results?: unknown }).results;
            const last: unknown = Array.isArray(results) ? results.at(-1) : undefined;
            const error =
              last && typeof last === 'object'
                ? (last as { error?: { message?: unknown } }).error?.message
                : undefined;
            const project = (test as { projectName?: unknown }).projectName;
            failures.push({
              title,
              project: typeof project === 'string' ? project : '(no project)',
              error: firstLine(error),
            });
          }
        }
      }
      walkSuites((suite as { suites?: unknown }).suites);
    }
  };
  walkSuites(parsed['suites']);
  return failures;
}

/**
 * Find Playwright's report in mixed command output. Docker/Corepack can print
 * JSON of their own before Playwright does, so generic "first JSON object"
 * extraction is deliberately not safe here. A Playwright report is selected
 * only when it carries Playwright's numeric final `stats.expected`. A generic
 * tool can emit a top-level `suites` array too, so that shape alone is not a
 * safe fallback.
 */
function extractPlaywrightReport(text: string): Record<string, unknown> | undefined {
  for (let start = text.indexOf('{'); start !== -1; start = text.indexOf('{', start + 1)) {
    const candidate = parseBalancedJsonObject(text, start);
    if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) continue;
    const report = candidate as Record<string, unknown>;
    const stats = report['stats'];
    if (
      stats &&
      typeof stats === 'object' &&
      typeof (stats as { expected?: unknown }).expected === 'number'
    ) {
      return report;
    }
  }
  return undefined;
}

function parseBalancedJsonObject(text: string, start: number): unknown {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let index = start; index < text.length; index++) {
    const char = text[index];
    if (inString) {
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') inString = true;
    else if (char === '{') depth++;
    else if (char === '}') {
      depth--;
      if (depth === 0) {
        try {
          return JSON.parse(text.slice(start, index + 1));
        } catch {
          return undefined;
        }
      }
    }
  }
  return undefined;
}

// ─── scan:osv licence gate: violation-table parsing ──────────────────────────

/**
 * One row of osv-scanner's `LICENSE VIOLATION` table.
 */
export interface LicenseViolation {
  /** The SPDX identifier (or `UNKNOWN`) that tripped the allowlist. */
  readonly license: string;
  readonly ecosystem: string;
  readonly packageName: string;
  readonly version: string;
}

/**
 * Parse the `LICENSE VIOLATION` rows out of a `scan:osv` run.
 *
 * `scan:osv` writes no machine-readable report — the scaffolded script prints
 * osv-scanner's tables to stdout and nothing else — so this is the
 * "checks that write nothing" fallback that
 * `devkit/how-to/update-acceptance-suite.md` sanctions, not a shortcut past a
 * report file. The parse is anchored on the table's own header rather than on
 * a bare substring match, so an unrelated mention of a package name elsewhere
 * in the output cannot satisfy it.
 *
 * Returns `[]` for a scan that resolved licences and found no violation. Use
 * {@link licenseResolutionRan} to tell that apart from a scan whose licence
 * half never ran at all.
 */
export function parseLicenseViolations(
  result: CommandResult,
): LicenseViolation[] {
  const lines = result.output.split('\n');
  const headerIdx = lines.findIndex(
    (l) => l.includes('LICENSE VIOLATION') && l.includes('PACKAGE'),
  );
  if (headerIdx === -1) return [];

  // Read the column order off the header instead of hardcoding positions. A
  // reordered osv-scanner table would otherwise mislabel every field silently,
  // and the licence negative would report a broken gate for a formatting change.
  const headerCells = splitTableRow(lines[headerIdx] ?? '');
  const columnOf = (label: string): number =>
    headerCells.findIndex((c) => c.toUpperCase() === label);
  const iLicense = columnOf('LICENSE VIOLATION');
  const iEcosystem = columnOf('ECOSYSTEM');
  const iPackage = columnOf('PACKAGE');
  const iVersion = columnOf('VERSION');
  if (iLicense < 0 || iEcosystem < 0 || iPackage < 0 || iVersion < 0) return [];
  const widest = Math.max(iLicense, iEcosystem, iPackage, iVersion);

  const rows: LicenseViolation[] = [];
  for (const line of lines.slice(headerIdx + 1)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('|')) {
      // Tolerate any non-row line BEFORE the first row — the `+---+` border
      // between the header and the first row is one. Stop at the first non-row
      // line AFTER them: that closes the table, and running past it would read
      // a later table's rows as licence violations.
      if (rows.length > 0) break;
      continue;
    }
    const cells = splitTableRow(trimmed);
    if (cells.length <= widest) continue;
    rows.push({
      license: cells[iLicense] ?? '',
      ecosystem: cells[iEcosystem] ?? '',
      packageName: cells[iPackage] ?? '',
      version: cells[iVersion] ?? '',
    });
  }
  return rows;
}

/**
 * One row of osv-scanner's vulnerability table (`OSV URL | CVSS | ECOSYSTEM | PACKAGE | VERSION | …`).
 */
export interface VulnerabilityRow {
  readonly osvUrl: string;
  readonly ecosystem: string;
  readonly packageName: string;
  readonly version: string;
}

/**
 * Parse the vulnerability rows out of a `scan:osv` run: the sibling of {@link parseLicenseViolations}, anchored on
 * the table's own header (`OSV URL` and `PACKAGE`) and reading its columns off that header. Returns `[]` when the
 * scan printed no vulnerability table; {@link osvVulnerabilityTotal} tells that apart from a scan whose
 * vulnerability half never ran.
 */
export function parseVulnerabilities(result: CommandResult): VulnerabilityRow[] {
  const lines = result.output.split('\n');
  const headerIdx = lines.findIndex((l) => l.includes('OSV URL') && l.includes('PACKAGE'));
  if (headerIdx === -1) return [];
  const headerCells = splitTableRow(lines[headerIdx] ?? '');
  const columnOf = (label: string): number => headerCells.findIndex((c) => c.toUpperCase() === label);
  const iUrl = columnOf('OSV URL');
  const iEcosystem = columnOf('ECOSYSTEM');
  const iPackage = columnOf('PACKAGE');
  const iVersion = columnOf('VERSION');
  if (iUrl < 0 || iEcosystem < 0 || iPackage < 0 || iVersion < 0) return [];
  const widest = Math.max(iUrl, iEcosystem, iPackage, iVersion);

  const rows: VulnerabilityRow[] = [];
  for (const line of lines.slice(headerIdx + 1)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('|')) {
      // The `+---+` border after the header is not a row; the first non-row line after a row closes the table.
      if (rows.length > 0) break;
      continue;
    }
    const cells = splitTableRow(trimmed);
    if (cells.length <= widest) continue;
    rows.push({
      osvUrl: cells[iUrl] ?? '',
      ecosystem: cells[iEcosystem] ?? '',
      packageName: cells[iPackage] ?? '',
      version: cells[iVersion] ?? '',
    });
  }
  return rows;
}

/**
 * The vulnerability count of osv-scanner's summary line (`Total N packages affected by M known vulnerabilities …`),
 * which it prints whenever its vulnerability half ran, with 0 too. `undefined` when the line is absent.
 */
export function osvVulnerabilityTotal(result: CommandResult): number | undefined {
  const m = /^Total \d+ packages? affected by (\d+) known vulnerabilit(?:y|ies)\b/m.exec(result.output);
  return m?.[1] === undefined ? undefined : Number(m[1]);
}

/**
 * The npm packages of a `pnpm-lock.yaml`, as `name@version`: the keys of its project document's `packages`, each
 * without a peer suffix. A package linked from a workspace or a checkout is an importer's `link:`, not a key here.
 */
export function lockfilePackages(source: string): Set<string> {
  const { packages } = parseProjectLockfile<{ packages?: Record<string, unknown> }>(source);
  return new Set(Object.keys(packages ?? {}).map((key) => key.replace(/\(.*$/, '')));
}

/**
 * The `scan:osv` findings that name a package new to the lockfile: each vulnerability row and each `LICENSE
 * VIOLATION` row whose `name@version` is in `after` and not in `before`, one line per row. Findings on packages the
 * lockfile held already are left to the rows that own them: a scaffold linked to a devkit checkout carries some of
 * its own (gco-devkit#1858).
 *
 * A scan whose findings cannot be read is a finding too, an `unread:` line, so a changed table never passes as
 * clean: the summary counts vulnerabilities but no vulnerability row names a package, or the scan failed and no row
 * of either table was read.
 */
export function findingsOnNewPackages(
  result: CommandResult,
  before: ReadonlySet<string>,
  after: ReadonlySet<string>,
): string[] {
  const isNew = (name: string, version: string): boolean =>
    after.has(`${name}@${version}`) && !before.has(`${name}@${version}`);
  const vulnerabilities = parseVulnerabilities(result).filter((row) => row.packageName !== '');
  const violations = parseLicenseViolations(result);
  const unread: string[] = [];
  const total = osvVulnerabilityTotal(result) ?? 0;
  if (total > 0 && vulnerabilities.length === 0) {
    const noun = total === 1 ? 'vulnerability' : 'vulnerabilities';
    unread.push(`unread: the summary counts ${total} known ${noun}, but no row of the vulnerability table was read`);
  }
  if (result.exitCode !== 0 && vulnerabilities.length === 0 && violations.length === 0) {
    unread.push(
      `unread: scan:osv exited ${result.exitCode}, but no vulnerability or licence-violation row was read`,
    );
  }
  return [
    ...unread,
    ...vulnerabilities
      .filter((row) => row.ecosystem === 'npm' && isNew(row.packageName, row.version))
      .map((row) => `vulnerability ${row.osvUrl}: ${row.packageName}@${row.version}`),
    ...violations
      .filter((row) => row.ecosystem === 'npm' && isNew(row.packageName, row.version))
      .map((row) => `licence violation ${row.license}: ${row.packageName}@${row.version}`),
  ];
}

/** Split one `| a | b |` table row into its trimmed cells. */
function splitTableRow(line: string): string[] {
  return line
    .trim()
    .split('|')
    .slice(1, -1)
    .map((c) => c.trim());
}

/**
 * Did the scan's LICENCE half actually run?
 *
 * osv-scanner prints a licence-summary table (`LICENSE | NO. OF PACKAGE
 * VERSIONS`) whenever `--licenses` resolved anything. Its ABSENCE is the
 * signal that licence resolution never happened — which is what a deps.dev
 * outage looks like, and is categorically different from "resolved everything
 * and found no violation".
 */
export function licenseResolutionRan(result: CommandResult): boolean {
  return /\|\s*LICENSE\s*\|\s*NO\. OF PACKAGE VERSIONS\s*\|/i.test(
    result.output,
  );
}

/**
 * Does this run look like it failed because it could not reach deps.dev?
 *
 * Licence resolution is network-only and is deliberately NOT guarded behind a
 * network-available predicate — a check that skips when the network is down
 * reports green while proving nothing. The cost of that decision is that a
 * network blip surfaces as a red run, so every licence assertion must be able
 * to say WHICH failure it hit: the gate not firing, or the scan not reaching
 * deps.dev. This recognises the second.
 */
export function looksLikeLicenseNetworkFailure(result: CommandResult): boolean {
  return /cannot retrieve licenses locally|dial tcp|network is unreachable|no such host|connection refused|i\/o timeout|context deadline exceeded|TLS handshake|deps\.dev.*(?:error|failed|unreachable)/i.test(
    result.output,
  );
}

/**
 * Render the licence half of a `scan:osv` run for a failure message, so a red
 * assertion says which of the two failures it hit rather than dumping bytes.
 */
export function describeLicenseOutcome(result: CommandResult): string {
  if (looksLikeLicenseNetworkFailure(result)) {
    return (
      'the scan could NOT REACH deps.dev — licence resolution is network-only ' +
      'and has no offline mode, so this is an environment failure, NOT a ' +
      'broken gate'
    );
  }
  if (!licenseResolutionRan(result)) {
    return (
      'the scan produced NO licence summary table at all — the licence half ' +
      'did not run (is `--licenses` still on `scan:osv`?), so this proves ' +
      'nothing either way about the gate'
    );
  }
  const rows = parseLicenseViolations(result);
  return rows.length === 0
    ? 'licence resolution RAN and reported ZERO violations — the gate did not fire'
    : `licence resolution RAN and reported ${rows.length} violation(s): ` +
        rows.map((r) => `${r.packageName}@${r.version} (${r.license})`).join(', ');
}

// ─── no-op proof: bundle-size:check ──────────────────────────────────────────

/**
 * Parse the reported worker bundle size (KB) from a `bundle-size:check` run.
 * `scripts/check-bundle-size.js` prints `Worker bundle size: <N>KB (limit: …)`.
 * Returns 0 when no size line is found.
 */
export function parseBundleSizeKb(result: CommandResult): number {
  const m = /bundle size:\s*(\d+)\s*KB/i.exec(result.output);
  if (m?.[1]) {
    const n = Number.parseInt(m[1], 10);
    if (Number.isFinite(n)) return n;
  }
  return 0;
}

// ─── Command-echo hygiene ────────────────────────────────────────────────────

/**
 * Drop the runner's echo of the command from combined output, keeping only what
 * the command actually EMITTED.
 *
 * `pnpm run <script>` and lefthook both print the command they are about to run on
 * a line starting with `$ `. For most checks that is harmless noise. For the
 * `scan:*` scripts it is actively misleading, because the script's whole body — its
 * `grep` pattern and every one of its error strings — is inside that line. Two
 * assertions were written against the raw output and BOTH read the echo instead of
 * the result:
 *
 *  - `/(\d+)\s+commits scanned/` matched `0 commits scanned` from the echoed
 *    `echo "…the scan did not run - 0 commits scanned"`, so a scan that really
 *    traversed 1 commit parsed as a no-op.
 *  - `expect(output).not.toContain('the scan did not run')` could never pass: the
 *    phrase is in the echoed script on every run, successful or not.
 *
 * Both are the same trap — a needle that appears in the command as well as in the
 * output — and it is invisible until the assertion is actually executed, which is
 * why the run check is worth more than the code review that read past it twice.
 */
export function withoutCommandEcho(output: string): string {
  return output
    .split('\n')
    .filter((line) => !/^\s*\$ /.test(line))
    .join('\n');
}

/**
 * At most `max` characters of `output`: its head and its tail, with the count
 * of characters dropped between them. A `max` of 0 keeps none of the output.
 *
 * A tail alone loses the start of a run, which is where a Playwright
 * `webServer` prints why it exited (gco-devkit#311).
 */
export function headAndTail(output: string, max: number): string {
  if (output.length <= max) return output;
  const kept = Math.max(0, max);
  const head = Math.floor(kept / 2);
  const tail = kept - head;
  const elided = output.length - kept;
  const noun = elided === 1 ? 'character' : 'characters';
  return `${output.slice(0, head)}\n… ${elided} ${noun} elided …\n${output.slice(output.length - tail)}`;
}

/**
 * The failure message for a command that exited non-zero: `label`, a note when
 * the harness killed it at `timeoutMs`, then the head and tail of its output.
 *
 * The note matters when the output is empty: a Playwright `webServer` whose
 * pre-launch probe hangs on a port that accepts and never answers prints
 * nothing before the harness kills it.
 */
export function commandFailureMessage(
  label: string,
  result: CommandResult,
  timeoutMs: number,
): string {
  const killed = result.timedOut
    ? ` (killed after ${Math.round(timeoutMs / 60_000)} min by the harness timeout)`
    : '';
  return `${label} failed${killed}:\n${headAndTail(result.output, 6000)}`;
}

// ─── no-op proof: scan:secrets:history ───────────────────────────────────────

/**
 * Read the number of commits a `gitleaks git` run traversed, from the scan's own
 * output (`10:35AM INF 277 commits scanned.`).
 *
 * This one denominator is NOT read from the report, which is the house rule
 * everywhere else ([Parse the report, not the table]). `gitleaks.json` is an array
 * of FINDINGS and nothing more: on a clean repository it is exactly `[]`, which is
 * indistinguishable from the report a scan that reached no commits would write. The
 * count of commits traversed exists only on stderr, so the no-op proof has to come
 * from there — the caller asserts the report parsed AND that this is `> 0`.
 *
 * Deliberately NOT a coverage measure. `scan-contract.md` §7 measured the counter
 * against three references on two repositories and found no equality holds — the
 * synthetic repo reported 5 while demonstrably traversing commits outside those 5,
 * and on `gco-devkit` the gap to `rev-list HEAD` is 2. `> 0` is the only assertion
 * the number supports, and it is the only one made of it.
 *
 * Returns 0 when no count line is present — itself the no-op signal.
 */
export function countGitleaksCommitsScanned(result: CommandResult): number {
  // TWO independent defences against reading the command echo instead of the
  // result (see `withoutCommandEcho`): strip the echo, and anchor on gitleaks'
  // own `INF` log level. The script's error string `- 0 commits scanned` carries
  // no `INF`, and its grep pattern `INF [1-9][0-9]* commits scanned` puts a `[`
  // where the anchor needs a digit — so neither can satisfy this even if the echo
  // were to survive stripping.
  const m = /INF\s+(\d+)\s+commits scanned/i.exec(
    withoutCommandEcho(result.output),
  );
  if (m?.[1]) {
    const n = Number.parseInt(m[1], 10);
    if (Number.isFinite(n)) return n;
  }
  return 0;
}

// ─── no-op proof: codegen-check ──────────────────────────────────────────────

/**
 * Count regular files under a directory (recursively). The codegen-check
 * proof: a `generate-check` / `openapi-codegen-check` over an EMPTY generated
 * dir is empty-vs-empty — a false pass. The positive must assert the generated
 * dir (`src/generated`, Go `pkg/api`) is NON-EMPTY before the diff.
 *
 * Returns 0 for a missing directory.
 */
export async function countFilesRecursive(dir: string): Promise<number> {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return 0;
  }
  let count = 0;
  for (const entry of entries) {
    if (entry.isDirectory()) {
      count += await countFilesRecursive(path.join(dir, entry.name));
    } else {
      count += 1;
    }
  }
  return count;
}

/** True when `p` is an existing directory. */
export async function isDir(p: string): Promise<boolean> {
  try {
    return (await stat(p)).isDirectory();
  } catch {
    return false;
  }
}

// ─── no-op proof: performance:page-weight ────────────────────────────────────

/** One budget category's totals, as the page-weight report writes them. */
export interface PageWeightCategory {
  readonly rawSize: number;
  readonly transferSize: number;
  readonly count: number;
  readonly files: readonly {
    readonly file: string;
    readonly transferSize: number;
    readonly discoveredVia: string;
  }[];
}

/** One island's attributed payload, as the page-weight report writes it. */
export interface PageWeightIsland {
  readonly componentExport: string | null;
  readonly client: string | null;
  readonly entries: readonly string[];
  readonly transferSize: number;
  /** Payload reachable only after a dynamic `import()` inside the island runs */
  readonly dynamicTransferSize: number;
  readonly files: readonly { readonly file: string }[];
}

/** One analyzed page in the page-weight report. */
export interface PageWeightPage {
  readonly pagePath: string;
  readonly violations: readonly string[];
  /** Page-wide totals across every category, including the HTML document. */
  readonly totals: { readonly rawSize: number; readonly transferSize: number };
  readonly assets: {
    // `external` is the checker's key for EVERY asset the page references —
    // local chunks included; it predates the rename and means "external to the
    // HTML document", not "cross-origin".
    readonly external: Record<string, PageWeightCategory>;
  };
  readonly hydration: {
    readonly islandCount: number;
    readonly walkedEagerTransferSize: number;
    readonly walkedDynamicTransferSize: number;
    readonly islands: readonly PageWeightIsland[];
  };
}

/**
 * The JSON report `performance:page-weight` writes under `.performance/`.
 *
 * A deliberate STRUCTURAL SUBSET of what the checker emits — it declares only
 * the fields the acceptance proofs read, so adding a field to the report never
 * breaks this file and a proof can never quietly depend on one nobody declared.
 */
export interface PageWeightReport {
  readonly units: { readonly budgets: string };
  readonly pages: readonly PageWeightPage[];
}

/**
 * Read the newest `.performance/page-weight-*.json` under a website directory.
 *
 * The JSON report, never the printed table: the table's columns are presentation
 * (they changed twice in this plan alone) and parsing them couples a proof to
 * formatting. The report is the tool's own machine-readable output and carries
 * the per-island attribution the table only summarizes.
 *
 * Newest by MTIME rather than by filename — the filename timestamp has one-second
 * resolution, so two runs inside the same second would tie.
 *
 * @param websitePath - absolute path of the website component directory
 * @throws when no report exists — a missing report means the check never ran,
 *   which every caller wants as a loud failure rather than a skipped assertion.
 */
export async function readNewestPageWeightReport(
  websitePath: string,
): Promise<PageWeightReport> {
  const reportDir = path.join(websitePath, '.performance');
  let names: string[];
  try {
    names = await readdir(reportDir);
  } catch {
    names = [];
  }
  const candidates = names.filter(
    (n) => n.startsWith('page-weight-') && n.endsWith('.json'),
  );
  if (candidates.length === 0) {
    throw new Error(
      `No .performance/page-weight-*.json under ${websitePath} — ` +
        `performance:page-weight did not write a report, so any assertion ` +
        `about what it measured would be vacuous.`,
    );
  }

  let newest = '';
  let newestMs = -1;
  for (const name of candidates) {
    const abs = path.join(reportDir, name);
    const mtimeMs = (await stat(abs)).mtimeMs;
    if (mtimeMs > newestMs) {
      newestMs = mtimeMs;
      newest = abs;
    }
  }
  return JSON.parse(await readFile(newest, 'utf-8')) as PageWeightReport;
}

/**
 * Every page path the build emitted for one route, across all locales, sorted.
 *
 * Read from `<websitePath>/dist/`, never from the scenario's declared locales:
 * Astro also builds the pseudo-locale twin (`/<fe>/en-XA/<route>`) of a
 * default-locale page, and a per-page budget keyed only on the default-locale
 * path leaves that twin on the `/*` default (gco-devkit#529). Enumerating what
 * was built means a locale added later is keyed too, not silently skipped.
 *
 * A page matches when its URL path's final segment is exactly `route`. For a
 * non-root page, paths are formed like the page-weight checker's
 * `htmlFileToPagePath`: relative to `dist/`, `/index.html` or `.html` dropped.
 * It is not a full re-implementation (the root page, `EXCLUDED_FILES` and
 * extension case differ). A caller that cross-checks every path against the
 * checker's report fails closed on any divergence.
 *
 * @param websitePath - absolute path of the website component directory
 * @param route - the page's final URL segment, e.g. `react-probe`
 * @throws when `dist/` is missing — no build means nothing to enumerate, which
 *   every caller wants as a loud failure rather than an empty list.
 */
export async function builtPagePaths(
  websitePath: string,
  route: string,
): Promise<string[]> {
  const distRoot = path.join(websitePath, 'dist');
  if (!(await isDir(distRoot))) {
    throw new Error(
      `No dist/ under ${websitePath} — the website was not built, so there ` +
        `are no pages to enumerate.`,
    );
  }
  const found: string[] = [];
  const walk = async (dir: string): Promise<void> => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const abs = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(abs);
        continue;
      }
      if (!entry.name.endsWith('.html')) continue;
      const rel = path.relative(distRoot, abs).split(path.sep).join('/');
      const pagePath =
        '/' +
        (rel.endsWith('/index.html')
          ? rel.slice(0, -'/index.html'.length)
          : rel.slice(0, -'.html'.length));
      if (pagePath.split('/').at(-1) === route) found.push(pagePath);
    }
  };
  await walk(distRoot);
  return found.sort();
}

/** The report entry for one page path, or `undefined` when it was not analyzed. */
export function pageWeightPage(
  report: PageWeightReport,
  pagePath: string,
): PageWeightPage | undefined {
  return report.pages.find((page) => page.pagePath === pagePath);
}

// ─── no-op proof: a11y ───────────────────────────────────────────────────────

/**
 * The JSON report the `a11y` check writes under `.a11y/`.
 *
 * A STRUCTURAL SUBSET, on the same terms as {@link PageWeightReport}: only the
 * fields an acceptance proof reads are declared.
 */
export interface A11yReport {
  readonly summary: {
    readonly totalPages: number;
    readonly totalViolations: number;
    readonly passed: boolean;
  };
  readonly scannedPages: readonly { readonly url: string; readonly httpStatus: number }[];
  /** One entry per violated axe rule, across every scanned page. */
  readonly violations: readonly { readonly id: string }[];
}

/**
 * Read the newest `.a11y/accessibility-report-*.json` under a website directory.
 *
 * Exit 0 is not evidence that this check did anything: for its whole life it
 * shelled out to `pnpm run preview -- --port …`, and once Astro 7 started
 * daemonizing `preview` under an agentic environment the harness misreported a
 * healthy server as `failed to start (exit code: 0)`. The mirror-image failure —
 * a run that starts nothing, scans nothing and reports success — is what the
 * caller's `totalPages > 0` assertion is against, and it can only be made from
 * the report.
 *
 * Newest by MTIME, for the same one-second-filename-resolution reason as
 * {@link readNewestPageWeightReport}.
 *
 * @param websitePath - absolute path of the website component directory
 * @throws when no report exists — a missing report means the check never ran.
 */
export async function readNewestA11yReport(websitePath: string): Promise<A11yReport> {
  const reportDir = path.join(websitePath, '.a11y');
  let names: string[];
  try {
    names = await readdir(reportDir);
  } catch {
    names = [];
  }
  const candidates = names.filter(
    (n) => n.startsWith('accessibility-report-') && n.endsWith('.json'),
  );
  if (candidates.length === 0) {
    throw new Error(
      `No .a11y/accessibility-report-*.json under ${websitePath} — ` +
        `a11y did not write a report, so any assertion about what it scanned ` +
        `would be vacuous.`,
    );
  }

  let newest = '';
  let newestMs = -1;
  for (const name of candidates) {
    const abs = path.join(reportDir, name);
    const mtimeMs = (await stat(abs)).mtimeMs;
    if (mtimeMs > newestMs) {
      newestMs = mtimeMs;
      newest = abs;
    }
  }
  return JSON.parse(await readFile(newest, 'utf-8')) as A11yReport;
}

// ─── Per-instance batteries ──────────────────────────────────────────────────

/**
 * Which battery a per-instance run `describe` registers.
 *
 *  - `full` — the FIRST instance of a component type runs every row for
 *    that type: both phases of every check.
 *  - `per-instance` — every LATER instance runs ONLY the rows whose property is
 *    genuinely per-instance (a per-component interpolated config, per-component
 *    codegen output, an instance-anchored lint glob, an instance-derived page
 *    path). Everything else executes identical code against identical inputs on
 *    the first instance, so a second run of it is duplicated work, not coverage.
 *
 * The row-by-row rationale lives in each `run-<family>-checks` file's header;
 * {@link scenarioCheckMatrix} declares the resulting check sets, and
 * `run-scenario-matrix` asserts the later-instance set is a proper, non-empty
 * subset of the first's.
 */
export type InstanceBattery = 'full' | 'per-instance';

/**
 * The slice of vitest's `it` a per-instance run file registers rows through.
 * Narrow on purpose: only what those files call.
 */
export interface RowRegistrar {
  skipIf(condition: boolean): (
    name: string,
    fn: () => void | Promise<void>,
    timeout?: number,
  ) => void;
}

/** Registers nothing — this row is not part of the battery being registered. */
function registerNothing(): void {
  /* deliberately empty — see UNREGISTERED_ROW */
}

/**
 * A registrar that registers NOTHING. Not `it.skip`: a skipped row would show
 * up as a skip, and the suite's `NoUnexpectedSkips` reporter treats an
 * unexplained skip as a failure — correctly, because "skipped" and "no longer
 * part of this battery" are different claims. A row the later instance does not
 * run must not exist for it at all.
 */
const UNREGISTERED_ROW: RowRegistrar = { skipIf: () => registerNothing };

/** One row of a per-instance run battery — one `it` in a `run-<family>-checks` file. */
export interface RunRow {
  /**
   * Stable key, unique within the family — `build:negative`,
   * `lint:code:restricted-import:negative`. Deliberately NOT the test title: titles
   * carry phase tags and prose and change for cosmetic reasons, and a row's
   * identity has to survive that.
   */
  readonly key: string;
  /**
   * The `package.json` script / `make` target the row executes. Several rows
   * share one check (a positive plus its negatives); the scenario→check matrix
   * is keyed on this, the batteries on the rows.
   */
  readonly check: string;
  /**
   * Whether a LATER instance of this component type still runs the row (the
   * per-instance halving). The survivor lists are per-ROW, not per-check: six of the nine
   * surviving check groups keep only part of the group.
   */
  readonly laterInstances: boolean;
  /**
   * The row needs the worker's i18n part (`"i18n": true`): it reads or mutates a
   * piece only the part renders, so a worker without the part does not run it.
   * {@link rowGate} and {@link scenarioCheckMatrix} both skip it there.
   */
  readonly localized?: true;
  /**
   * The row needs an HTTP worker (role `http`): it reads its OpenAPI surface (the codegen output `lint:tsc` checks),
   * its bundle or its error codes (`src/errors.ts`), none of which a host of Durable Object classes has.
   * {@link rowGate} and {@link scenarioCheckMatrix} both skip it on a host.
   */
  readonly http?: true;
}

/**
 * Every row each `run-<family>-checks` file registers, in registration order,
 * with the per-instance battery column. `rowGate` binds this table to the file — an
 * unknown key, a duplicate key, or a declared row the file never registers all
 * THROW at collection — and {@link scenarioCheckMatrix} derives the matrix from
 * it. So a check reaches the matrix only if a registered row exercises it, and
 * the halving is declared exactly once.
 *
 * The per-row rationale for every `laterInstances: true` lives in the owning
 * file's header table.
 */
const RUN_ROWS: Record<PerInstanceFamily, readonly RunRow[]> = {
  website: [
    { key: 'build:positive', check: 'build', laterInstances: true },
    { key: 'build:negative', check: 'build', laterInstances: false },
    // The build's last step, `scripts/i18n/assert-build.ts`, on an emptied
    // compiled catalog. The script and the catalogs it reads render the same for
    // every website.
    { key: 'build:assert:negative', check: 'build', laterInstances: false },
    // The Tailwind scan boundary (gco-devkit#217). Both rows read the CSS the
    // build EMITS, so they run the `build` check. `laterInstances: false` on
    // both: `src/styles/global.css` ships verbatim to every website and the
    // glob it declares is relative to that file, so a second instance scans the
    // same shape against the same stylesheet.
    { key: 'tailwind-scan:positive', check: 'build', laterInstances: false },
    { key: 'tailwind-scan:negative', check: 'build', laterInstances: false },
    { key: 'format:check:positive', check: 'format:check', laterInstances: false },
    { key: 'format:check:negative', check: 'format:check', laterInstances: false },
    { key: 'lint:css:positive', check: 'lint:css', laterInstances: false },
    { key: 'lint:css:negative', check: 'lint:css', laterInstances: false },
    // The shared config's px font-size rule and its disable-comment grading
    // (`@galanov-and-co/config-stylelint`, gco-devkit#1251). `.stylelintrc.json`
    // and `global.css` ship verbatim to every website, so a later instance
    // lints the same sources under the same config.
    { key: 'lint:css:px-font-size-astro:negative', check: 'lint:css', laterInstances: false },
    { key: 'lint:css:px-text-token:negative', check: 'lint:css', laterInstances: false },
    { key: 'lint:css:descriptionless-disable:negative', check: 'lint:css', laterInstances: false },
    { key: 'lint:css:reasoned-px-token:positive', check: 'lint:css', laterInstances: false },
    { key: 'lint:code:positive', check: 'lint:code', laterInstances: false },
    { key: 'lint:code:negative', check: 'lint:code', laterInstances: false },
    { key: 'lint:astro:positive', check: 'lint:astro', laterInstances: true },
    { key: 'lint:astro:negative', check: 'lint:astro', laterInstances: false },
    { key: 'lint:svelte:positive', check: 'lint:svelte', laterInstances: false },
    { key: 'lint:svelte:negative', check: 'lint:svelte', laterInstances: false },
    { key: 'test:unit:svelte-island:positive', check: 'test:unit', laterInstances: false },
    { key: 'test:unit:svelte-island:negative', check: 'test:unit', laterInstances: false },
    { key: 'test:unit:arch-fitness:positive', check: 'test:unit', laterInstances: false },
    { key: 'test:unit:arch-fitness:negative', check: 'test:unit', laterInstances: false },
    { key: 'lint:code:svelte-boundary:negative', check: 'lint:code', laterInstances: false },
    { key: 'lint:code:svelte-a11y:negative', check: 'lint:code', laterInstances: false },
    { key: 'test:unit:positive', check: 'test:unit', laterInstances: false },
    { key: 'test:unit:negative', check: 'test:unit', laterInstances: false },
    { key: 'test:unit:coverage-drop:negative', check: 'test:unit', laterInstances: false },
    { key: 'test:integration:positive', check: 'test:integration', laterInstances: false },
    { key: 'test:integration:negative', check: 'test:integration', laterInstances: false },
    { key: 'a11y:positive', check: 'a11y', laterInstances: false },
    { key: 'a11y:negative', check: 'a11y', laterInstances: false },
    // foundation.md §9's 44px touch-target floor, carried by `.axe.json`'s
    // `checks` block. `laterInstances: false`: `.axe.json` renders the same
    // `checks` for every website, and the tester is copied verbatim.
    { key: 'a11y:target-size:negative', check: 'a11y', laterInstances: false },
    { key: 'seo:check:positive', check: 'seo:check', laterInstances: false },
    { key: 'seo:check:negative', check: 'seo:check', laterInstances: false },
    { key: 'performance:page-weight:positive', check: 'performance:page-weight', laterInstances: false },
    { key: 'performance:page-weight:document:negative', check: 'performance:page-weight', laterInstances: false },
    { key: 'performance:page-weight:island-graph:negative', check: 'performance:page-weight', laterInstances: false },
    // The per-page budget KEY is the instance-derived page path — the one
    // page-weight row a later website keeps.
    { key: 'performance:page-weight:react-island', check: 'performance:page-weight', laterInstances: true },
    // The built pages' own tests (`tests/build/*.build.test.ts`). They and the
    // two sources the negatives break (`BaseLayout.astro`,
    // `LanguagePicker.astro`) ship verbatim to every website.
    { key: 'test:build:positive', check: 'test:build', laterInstances: false },
    { key: 'test:build:head:negative', check: 'test:build', laterInstances: false },
    { key: 'test:build:picker:negative', check: 'test:build', laterInstances: false },
    { key: 'vrt:check:positive', check: 'vrt:check', laterInstances: false },
    { key: 'vrt:check:negative', check: 'vrt:check', laterInstances: false },
    { key: 'performance:lighthouse:positive', check: 'performance:lighthouse', laterInstances: false },
  ],
  worker: [
    { key: 'build:positive', check: 'build', laterInstances: false },
    { key: 'build:negative', check: 'build', laterInstances: false },
    { key: 'build:bundle-input:negative', check: 'build', laterInstances: false, localized: true },
    { key: 'build:language-gate:negative', check: 'build', laterInstances: false, localized: true },
    { key: 'format:check:positive', check: 'format:check', laterInstances: false },
    { key: 'format:check:negative', check: 'format:check', laterInstances: false },
    { key: 'lint:code:positive', check: 'lint:code', laterInstances: false },
    { key: 'lint:code:negative', check: 'lint:code', laterInstances: false },
    { key: 'lint:code:physical-direction:negative', check: 'lint:code', laterInstances: false },
    { key: 'lint:tsc:positive', check: 'lint:tsc', laterInstances: false, http: true },
    { key: 'lint:tsc:negative', check: 'lint:tsc', laterInstances: false, http: true },
    { key: 'openapi:codegen:check:positive', check: 'openapi:codegen:check', laterInstances: true, http: true },
    { key: 'openapi:codegen:check:negative', check: 'openapi:codegen:check', laterInstances: true, http: true },
    { key: 'test:unit:positive', check: 'test:unit', laterInstances: false },
    { key: 'test:unit:negative', check: 'test:unit', laterInstances: false },
    { key: 'test:unit:coverage-drop:negative', check: 'test:unit', laterInstances: false },
    {
      key: 'test:unit:error-code-key:negative',
      check: 'test:unit',
      laterInstances: false,
      localized: true,
      http: true,
    },
    { key: 'test:integration:positive', check: 'test:integration', laterInstances: false },
    { key: 'test:integration:negative', check: 'test:integration', laterInstances: false },
    { key: 'bundle-size:check:positive', check: 'bundle-size:check', laterInstances: true, http: true },
    { key: 'bundle-size:check:negative', check: 'bundle-size:check', laterInstances: true, http: true },
  ],
  go: [
    { key: 'fmt-check:positive', check: 'fmt-check', laterInstances: false },
    { key: 'fmt-check:negative', check: 'fmt-check', laterInstances: false },
    { key: 'lint:positive', check: 'lint', laterInstances: false },
    { key: 'lint:negative', check: 'lint', laterInstances: false },
    { key: 'openapi-codegen-check:positive', check: 'openapi-codegen-check', laterInstances: true },
    { key: 'openapi-codegen-check:negative', check: 'openapi-codegen-check', laterInstances: true },
    { key: 'test-cover:positive', check: 'test-cover', laterInstances: false },
    { key: 'test-cover:negative', check: 'test-cover', laterInstances: false },
    { key: 'test-cover:coverage-drop:negative', check: 'test-cover', laterInstances: false },
  ],
  mobile: [
    // The Expo catalog boundary + singleton gate. `laterInstances: false` on
    // both: it derives from the workspace-level `catalogs.expo` block and the
    // mobile importer's own manifest, and a second mobile instance is emitted
    // from the same template against the same catalog — there is no per-instance
    // property for it to have. It runs FIRST in the emitted `quality:local`, so
    // it is declared first here.
    { key: 'deps:expo-catalog:check:positive', check: 'deps:expo-catalog:check', laterInstances: false },
    { key: 'deps:expo-catalog:check:negative', check: 'deps:expo-catalog:check', laterInstances: false },
    { key: 'format:check:positive', check: 'format:check', laterInstances: true },
    { key: 'format:check:negative', check: 'format:check', laterInstances: false },
    { key: 'lint:code:positive', check: 'lint:code', laterInstances: false },
    { key: 'lint:code:no-unused-vars:negative', check: 'lint:code', laterInstances: false },
    { key: 'lint:code:test-filename:negative', check: 'lint:code', laterInstances: false },
    // Anchored at `src/app/**` — the deepest directory probe, and after the
    // halving the sole cover for "this app's ESLint composition loads".
    { key: 'lint:code:restricted-import:negative', check: 'lint:code', laterInstances: true },
    { key: 'lint:code:color-literal:negative', check: 'lint:code', laterInstances: false },
    // `laterInstances: false` on both: the setting and the override are emitted
    // identically from one template, so a second instance has no property of its own.
    { key: 'lint:code:import-order-internal:negative', check: 'lint:code', laterInstances: false },
    { key: 'lint:code:import-order-layout:negative', check: 'lint:code', laterInstances: false },
    { key: 'test:unit:positive', check: 'test:unit', laterInstances: false },
    { key: 'test:unit:negative', check: 'test:unit', laterInstances: false },
    // The 1.5 line-height floor and the font coverage check, each red on
    // the defect it exists for. `laterInstances: false` on both: the tests,
    // `global.css` and `bundled-faces.ts` are emitted identically from one
    // template, so a second app has no property of its own here.
    {
      key: 'test:unit:line-height-floor:negative',
      check: 'test:unit',
      laterInstances: false,
    },
    {
      key: 'test:unit:font-coverage:negative',
      check: 'test:unit',
      laterInstances: false,
    },
    { key: 'build:positive', check: 'build', laterInstances: true },
    { key: 'build:negative', check: 'build', laterInstances: false },
    // The Tailwind token entry's presence in the bundle's module graph
    // (gco-devkit#215). `laterInstances: false`: the property is the root
    // layout's import of `src/global.css`, emitted identically from one
    // template against one `global.css` — a second mobile instance has no
    // per-instance property here.
    { key: 'build:token-graph:negative', check: 'build', laterInstances: false },
    // The release build's Sentry upload steps find and run `sentry-cli` from the
    // app directory (gco-devkit#982). `laterInstances: false`: the declaration
    // is one template line against one catalog entry, the same in every app.
    { key: 'build:sentry-cli:positive', check: 'build', laterInstances: false },
    // EAS's order replayed: the hook, then prebuild (gco-devkit#933).
    // `laterInstances: false` on both: the script is emitted from one template
    // line and differs between apps only in the `--component` name `i18n:sync`
    // passes, which `structure-i18n-sync-scope` reads for every app.
    { key: 'eas-build-pre-install:positive', check: 'eas-build-pre-install', laterInstances: false },
    { key: 'eas-build-pre-install:negative', check: 'eas-build-pre-install', laterInstances: false },
  ],
};

/**
 * The registration gate one per-instance `describe` uses. Call it with a row's
 * key to get the registrar for that row — `it` when this battery runs it, a
 * no-op otherwise:
 *
 * ```ts
 * const rows = rowGate('worker', it, { battery });
 * rows('build:negative').skipIf(gate.skip)('build — fails …', async () => { … });
 * rows.assertComplete();
 * ```
 */
export interface RowGate {
  (key: string): RowRegistrar;
  /** Whether this battery runs the row. Records the query, as calling does. */
  runs(key: string): boolean;
  /** Throw unless every declared row of the family was queried exactly once. */
  assertComplete(): void;
}

/**
 * The `vrt:check` rows of {@link RUN_ROWS}.website. `run-website-visual`
 * registers them (`{ only: VISUAL_ROW_KEYS }`) and `run-website-checks` the
 * rest (`{ except: VISUAL_ROW_KEYS }`), so the slow Docker-run rows time, and
 * run, on their own while the family stays one table.
 */
export const VISUAL_ROW_KEYS: readonly string[] = ['vrt:check:positive', 'vrt:check:negative'];

/**
 * The {@link RUN_ROWS}.mobile rows that compile Hermes bytecode with `expo
 * export`. `run-mobile-hermes-export` registers them (`{ only:
 * HERMES_EXPORT_ROW_KEYS }`) and `run-mobile-checks` the rest (`{ except:
 * HERMES_EXPORT_ROW_KEYS }`): hermesc ships only as an x86-64 Linux binary, so
 * these rows need a host that runs it (`harness/hermes-host.ts`,
 * gco-devkit#1311) and the rest of the family does not.
 */
export const HERMES_EXPORT_ROW_KEYS: readonly string[] = ['build:positive', 'build:token-graph:negative'];

/**
 * The part of a family's rows one file registers: `only` these keys, or all
 * `except` these. Several files can then split one family's table between
 * them, and each file's {@link RowGate.assertComplete} still covers its part.
 */
export interface RowScope {
  readonly only?: readonly string[];
  readonly except?: readonly string[];
}

/**
 * {@link rowGate}'s options: the `battery` the file registers, its
 * {@link RowScope}, and the rows (a unit test passes its own table).
 */
export interface RowGateOptions extends RowScope {
  readonly battery: InstanceBattery;
  /**
   * Whether the component takes the i18n part: a row marked `localized` runs
   * only where it does. A worker passes its manifest flag; the families without
   * the part leave it out.
   */
  readonly localized?: boolean;
  /** A worker's role: a host (`durable-object`) skips every row marked `http`. The other families leave it out. */
  readonly role?: WorkerRole;
  readonly rows?: readonly RunRow[];
}

/**
 * Bind a `run-<family>-checks` file's registrations to {@link RUN_ROWS}.
 *
 * `testApi` is the caller's `it` — passed in rather than imported so the
 * harness stays free of a vitest import. `battery` picks the rows this
 * instance runs; `only` or `except` narrows them to the ones this file
 * registers ({@link RowScope}).
 *
 * Four throws, all at COLLECTION time, which is what makes the table and the
 * file provably the same set: an undeclared key (the matrix could not see that
 * row's check), a key outside the file's scope, a key registered twice (a
 * copy-paste that would silently give one row two batteries), and — via
 * {@link RowGate.assertComplete} — a declared row in scope the file never
 * registers (the matrix would declare coverage nothing runs). A scope naming a
 * key the table does not declare throws too, so a renamed row cannot drop out
 * of every file's scope unseen.
 */
export function rowGate(
  family: PerInstanceFamily,
  testApi: RowRegistrar,
  { battery, rows = RUN_ROWS[family], localized = true, role = 'http', ...scope }: RowGateOptions,
): RowGate {
  const all = new Map(rows.map((row) => [row.key, row]));
  if (all.size !== rows.length) {
    const seen = new Set<string>();
    const twice = rows
      .map((row) => row.key)
      .filter((key) => seen.has(key) || (seen.add(key), false));
    throw new Error(
      `[run rows] RUN_ROWS.${family} declares ${twice.join(', ')} more than once; ` +
        `a key names exactly one row.`,
    );
  }
  if (scope.only !== undefined && scope.except !== undefined) {
    throw new Error(`[run rows] a ${family} row scope takes \`only\` or \`except\`, not both.`);
  }
  const scoped = scope.only ?? scope.except ?? [];
  const unknown = scoped.filter((key) => !all.has(key));
  if (unknown.length > 0) {
    throw new Error(
      `[run rows] the ${family} row scope names ${unknown.join(', ')}, which ` +
        `RUN_ROWS.${family} does not declare.`,
    );
  }
  const inScope = (key: string): boolean =>
    scope.only !== undefined ? scope.only.includes(key) : !(scope.except ?? []).includes(key);
  const declared = new Map([...all].filter(([key]) => inScope(key)));
  const queried = new Set<string>();

  const runs = (key: string): boolean => {
    if (all.has(key) && !declared.has(key)) {
      throw new Error(
        `[run rows] run row "${family}/${key}" is registered outside this file's ` +
          `scope; the file the scope assigns it to registers it.`,
      );
    }
    const row = declared.get(key);
    if (row === undefined) {
      throw new Error(
        `[run rows] run row "${family}/${key}" is registered but not declared in ` +
          `RUN_ROWS.${family} (harness/run.ts). Declare it — the check it runs, ` +
          `and whether a later instance keeps it — or the scenario→check ` +
          `matrix cannot see the coverage it adds.`,
      );
    }
    if (queried.has(key)) {
      throw new Error(
        `[run rows] run row "${family}/${key}" is registered twice; a key names ` +
          `exactly one row.`,
      );
    }
    queried.add(key);
    return rowRuns(row, battery, localized, role);
  };

  const gate = ((key: string): RowRegistrar =>
    runs(key) ? testApi : UNREGISTERED_ROW) as RowGate;
  gate.runs = runs;
  gate.assertComplete = (): void => {
    const missing = [...declared.keys()].filter((key) => !queried.has(key));
    if (missing.length > 0) {
      throw new Error(
        `[run rows] RUN_ROWS.${family} declares ${missing.length} row(s) this file ` +
          `never registers: ${missing.join(', ')}. The scenario→check matrix ` +
          `derives ${family}'s checks from that table, so a stale entry ` +
          `declares coverage that does not happen.`,
      );
    }
  };
  return gate;
}

/**
 * The row KEYS a LATER instance of `family` still registers — the per-instance survivor
 * list at the granularity the decision was actually made at.
 *
 * The scenario→check matrix is keyed on CHECKS, and six of the nine surviving
 * check groups keep only part of the group, so a check-level assertion cannot
 * see a row-level loss: drop `openapi:codegen:check:positive` and the check still
 * appears in the derived set because its negative row carries it. Measured, not
 * assumed — that mutation left the matrix green while `run-worker-checks`
 * registered one row fewer for `edge`. `run-scenario-matrix` pins what this
 * returns.
 */
export function laterInstanceRows(family: PerInstanceFamily): string[] {
  return RUN_ROWS[family].filter((row) => row.laterInstances).map((row) => row.key);
}

/**
 * The row KEYS of `family` that need the i18n part: a worker without the part
 * registers none of them. The check-level matrix cannot see a skipped row (each
 * marked row's check is carried by unmarked rows too), so `run-scenario-matrix`
 * pins what this returns.
 */
export function localizedRows(family: PerInstanceFamily): string[] {
  return RUN_ROWS[family].filter((row) => row.localized === true).map((row) => row.key);
}

/**
 * The row KEYS of `family` that need an HTTP worker: a host registers none of them. `run-scenario-matrix` pins what
 * this returns.
 */
export function httpRows(family: PerInstanceFamily): string[] {
  return RUN_ROWS[family].filter((row) => row.http === true).map((row) => row.key);
}

/** Whether an instance of this battery, i18n part and role runs `row`: the one rule `rowGate` and the matrix share. */
function rowRuns(row: RunRow, battery: InstanceBattery, localized: boolean, role: WorkerRole): boolean {
  return (
    (battery === 'full' || row.laterInstances) &&
    (localized || row.localized !== true) &&
    (role === 'http' || row.http !== true)
  );
}

/**
 * Every declared row, as `<family>/<key>` with its later-instance flag,
 * ` localized=true` on a row that needs the i18n part and ` http=true` on one that needs an HTTP worker — the parity
 * inventory reads this.
 */
export function runRowKeys(): string[] {
  return (Object.keys(RUN_ROWS) as PerInstanceFamily[]).flatMap((family) =>
    RUN_ROWS[family].map(
      (row) =>
        `${family}/${row.key} laterInstances=${String(row.laterInstances)}` +
        (row.localized === true ? ' localized=true' : '') +
        (row.http === true ? ' http=true' : ''),
    ),
  );
}

/** The distinct checks one battery of a family exercises, in row order: a component without the i18n part skips the rows that need it. */
function batteryChecks(family: PerInstanceFamily, { battery, localized, role }: FamilyInstance): string[] {
  const checks: string[] = [];
  for (const row of RUN_ROWS[family]) {
    if (!rowRuns(row, battery, localized, role ?? 'http')) continue;
    if (!checks.includes(row.check)) checks.push(row.check);
  }
  return checks;
}

// ─── Scenario → check matrix ─────────────────────────────────────────────────

/** One instance of a per-instance family in a scenario, with the battery it runs. */
export interface FamilyInstance {
  readonly name: string;
  readonly battery: InstanceBattery;
  /** Whether it takes the i18n part: a worker whose scenario component is `localized`; every other family's does. */
  readonly localized: boolean;
  /** A worker's role; the other families have none. */
  readonly role?: WorkerRole;
}

/**
 * Each instance of `family` in `scenario`, in order, with its battery: the
 * first instance of each shape runs the full battery, every later one the
 * per-instance battery. A worker's shape is whether it takes the i18n part, so
 * a worker with the part and one without are each the first of their shape.
 * A host of Durable Object classes is a worker of role `durable-object`: it
 * takes no HTTP worker's slot and runs the per-instance battery less the rows
 * marked `http`, which is none of them.
 * `scenarioCheckMatrix` and the `run-<family>-checks` files both read this.
 */
export function familyInstances(scenario: Scenario, family: PerInstanceFamily): FamilyInstance[] {
  const soFar = new Map<boolean, number>();
  return scenario.components
    .filter((comp) => comp.type === family)
    .map((comp) => {
      const localized = family !== 'worker' || comp.localized === true;
      if (family !== 'worker') return { name: comp.name, battery: firstOrLater(soFar, localized), localized };
      if (comp.role === 'durable-object') {
        return { name: comp.name, battery: 'per-instance', localized, role: 'durable-object' };
      }
      return { name: comp.name, battery: firstOrLater(soFar, localized), localized, role: 'http' };
    });
}

/** `full` for the first instance of a shape, `per-instance` after it; counts the instance. */
function firstOrLater(soFar: Map<boolean, number>, shape: boolean): InstanceBattery {
  const ordinal = soFar.get(shape) ?? 0;
  soFar.set(shape, ordinal + 1);
  return ordinal === 0 ? 'full' : 'per-instance';
}

/** Whether `instance` runs any of `family`'s rows: a host runs none of a worker's. */
export function instanceRunsRows(family: PerInstanceFamily, instance: FamilyInstance): boolean {
  return batteryChecks(family, instance).length > 0;
}

/** A single check a scenario exercises at the run tier. */
export interface RunTierCheck {
  /** Stable id, e.g. `website:main:build`. */
  readonly id: string;
  /** The check family — groups the rows. */
  readonly family:
    | 'root'
    | 'website'
    | 'worker'
    | 'go'
    | 'mobile'
    | 'e2e'
    | 'lefthook';
  /**
   * The check itself — the `package.json` script, `make` target or lefthook
   * hook name. Carried as its own field so per-instance comparisons never have
   * to split the id: check names contain `:` (`openapi:codegen:check`).
   */
  readonly check: string;
  /** The component instance the check belongs to (for per-instance asserts). */
  readonly instance?: string;
}

/** The component families whose run battery is registered per instance. */
export type PerInstanceFamily = 'website' | 'worker' | 'go' | 'mobile';

/**
 * The lefthook hooks each component type contributes, as name SUFFIXES —
 * `<instance>-<suffix>`. Mirrors `src/scaffold/project-files/lefthook.ts`,
 * which is the sole source of every conditional hook.
 */
const LEFTHOOK_COMPONENT_HOOKS: Record<PerInstanceFamily, readonly string[]> = {
  website: [
    'format',
    'lint-code',
    'lint-css',
    'test-unit',
    'lint-tsc',
    'lint-astro',
    'lint-svelte',
    // pre-push
    'page-weight',
  ],
  worker: ['format', 'lint-code', 'test-unit', 'lint-tsc'],
  go: ['quality'],
  mobile: ['format', 'lint-code', 'lint-tsc', 'test-unit'],
};

/** True for the component types that carry a per-instance run battery. */
function isPerInstanceFamily(type: string): type is PerInstanceFamily {
  return type in RUN_ROWS;
}

/**
 * The scenario→check matrix. Pure function of a scenario's shape — maps
 * each scenario to the concrete set of run checks it exercises, keyed on the
 * instance ORDINAL per type and shape (a worker with the i18n part, one
 * without): the first instance of each carries the full battery of its shape,
 * every later one carries the reduced per-instance battery. This is
 * the matrix the suite exists to deliver, and
 * `run-scenario-matrix` asserts it directly.
 *
 * The per-component families are DERIVED from {@link RUN_ROWS}, the same table
 * `rowGate` binds each `run-<family>-checks` file to, so a check reaches the
 * matrix only if a registered row exercises it and the halving is declared
 * exactly once. The root / e2e / lefthook families are still hand-written
 * against files this table does not cover; `run-scenario-matrix` pins those.
 */
export function scenarioCheckMatrix(scenario: Scenario): RunTierCheck[] {
  const checks: RunTierCheck[] = [];

  // Root-level checks — present for every scenario that has an HTTP worker or go (the
  // openapi family; a host of Durable Object classes has none) or always (deps:overrides:check, scan:*).
  const hasWorkerOrGo = scenario.components.some((c) => isHttpWorker(c) || c.type === 'go');
  for (const check of [
    'deps:overrides:check',
    'scan:semgrep',
    'scan:osv',
    // The mode `run-root-checks` EXECUTES. Not `scan:secrets`, which is `dir`
    // mode and explicitly not a gate (scan-contract.md §2: measured, `dir`
    // exits 0 on a credential that was committed and removed in the next
    // commit, which `git` catches) — declaring it would claim a gate that does
    // not run.
    'scan:secrets:history',
    'gco-doctor',
    // Two rows in `run-root-checks` execute this — the positive that
    // names what it graded, and the negative that re-adds an `@expo/*`
    // exemption. Declared here because the matrix's job is to say what run
    // covers; a check that runs and is not declared is coverage the deliverable
    // cannot see, which is the same drift as declaring one that never runs.
    'deps:maturity-gate:check',
  ]) {
    checks.push({ id: `root:${check}`, family: 'root', check });
  }
  // NOT `root:commitlint`: `run-root-checks` runs no commitlint. It is a
  // commit-msg lefthook hook, and is declared in the lefthook family below.
  if (hasWorkerOrGo) {
    for (const check of ['openapi:codegen:check', 'openapi:manifest:check']) {
      checks.push({ id: `root:${check}`, family: 'root', check });
    }
  }

  // Per-component families, keyed on the instance ordinal within the type and
  // shape (`familyInstances`).
  const instances = new Map(
    (Object.keys(RUN_ROWS) as PerInstanceFamily[]).flatMap((family) =>
      familyInstances(scenario, family).map((instance) => [`${family}/${instance.name}`, instance] as const),
    ),
  );
  for (const comp of scenario.components) {
    if (!isPerInstanceFamily(comp.type)) continue;
    const family = comp.type;
    const instance = instances.get(`${family}/${comp.name}`);
    if (instance === undefined) continue;
    for (const check of batteryChecks(family, instance)) {
      checks.push({ id: `${family}:${comp.name}:${check}`, family, check, instance: comp.name });
    }
  }

  // lefthook — the hooks the scenario's `lefthook.yml` carries, per
  // `src/scaffold/project-files/lefthook.ts`. `run-lefthook` runs the
  // protocol against `full-stack` (create AND add) and `mobile-only`; the
  // hook SET is a property of every scenario's project, exactly like the
  // per-component script checks above.
  for (const comp of scenario.components) {
    if (!isPerInstanceFamily(comp.type)) continue;
    for (const suffix of LEFTHOOK_COMPONENT_HOOKS[comp.type]) {
      const hook = `${comp.name}-${suffix}`;
      checks.push({
        id: `lefthook:${hook}`,
        family: 'lefthook',
        check: hook,
        instance: comp.name,
      });
    }
  }
  if (hasWorkerOrGo) {
    checks.push({
      id: 'lefthook:openapi-codegen-check',
      family: 'lefthook',
      check: 'openapi-codegen-check',
    });
  }
  // The skeleton's unconditional hooks — every project has them from birth.
  //
  // `prevent-commit-to-main` / `prevent-push-to-main` arrived with the branch
  // guards (`4161db8`) and were added HERE because this comparison went red on
  // the merge: it is a sorted set equality against the scaffolder's real
  // emitted `lefthook.yml`, so two new skeleton hooks the matrix did not
  // declare failed six scenarios by name. That is the guard working — the
  // declaration is meant to track what is emitted, and this is the first real
  // drift since it was built. Adding them here is the fix; relaxing the
  // equality would not be. `i18n-check` and `i18n-scope` came the same way:
  // every project has a root `i18n/`, and `run-lefthook` runs both.
  for (const hook of [
    'secret-scan',
    'i18n-check',
    'gco-doctor',
    'commitlint',
    'i18n-scope',
    'prevent-commit-to-main',
    'prevent-push-to-main',
  ]) {
    checks.push({ id: `lefthook:${hook}`, family: 'lefthook', check: hook });
  }

  // e2e — the Playwright smoke workspace is emitted for scenarios with an HTTP
  // component (website/worker/go); a mobile-only project has no HTTP target,
  // so the smoke run is not claimed there. format/lint ride along on every
  // scenario that emits the e2e workspace. The run row is `test:e2e:smoke` (the
  // tagged subset `run-e2e-checks` executes), not the full `test:e2e`.
  const hasHttp = scenario.components.some((c) => c.type !== 'mobile');
  if (hasHttp) {
    checks.push({ id: 'e2e:test:e2e:smoke', family: 'e2e', check: 'test:e2e:smoke' });
  }
  checks.push({ id: 'e2e:format:check', family: 'e2e', check: 'format:check' });
  checks.push({ id: 'e2e:lint:code', family: 'e2e', check: 'lint:code' });

  return checks;
}

// ─── no-op proof: deps:overrides:check ───────────────────────────────────────

/** The `check-stale-overrides` section header for the overrides half. */
export const OVERRIDES_SECTION = 'pnpm-workspace.yaml → overrides';

/**
 * The lines `check-stale-overrides` printed under its `overrides` section — the
 * entry lines and their verdict lines, trimmed, in order.
 *
 * Reading the SECTION rather than the whole output is what lets the run rows say
 * something about the overrides half specifically. The tool grades three sources
 * in one run (`overrides`, `peerDependencyRules.allowedVersions`, Renovate caps)
 * and folds them into a single exit code, so an exit-code or whole-output
 * substring assertion cannot tell which source spoke. That matters here and not
 * hypothetically: a freshly scaffolded project's allowedVersions half reports
 * entries of its own (measured 2026-09-22), which would stand in for a missing
 * finding in the half the row injected into.
 *
 * Returns `[]` when the section holds no graded entry. The tool prints exactly
 * one explanatory `no `overrides` key …` line in that case, and an explanation
 * is not a verdict.
 */
export function overridesSectionVerdicts(output: string): string[] {
  const lines = withoutCommandEcho(output).split('\n');
  const start = lines.findIndex((line) => line.trim() === OVERRIDES_SECTION);
  if (start === -1) return [];
  const collected: string[] = [];
  // Skip the header and the `-----` rule under it.
  for (const raw of lines.slice(start + 2)) {
    const line = raw.trim();
    if (line.length === 0) continue;
    // The next section's header ends this one; so does the summary.
    if (line.startsWith('Summary:') || line.startsWith('Errors')) break;
    if (line.includes('→') || /^-{3,}$/.test(line)) break;
    if (line.startsWith('no `overrides` key')) continue;
    collected.push(line);
  }
  return collected;
}

// ─── Proof-of-work readers ───────────────────────────────────────────────────
//
// Each reader returns what only a check that DID its work can emit — a report
// it wrote, a count it got by reading, a verdict line its tool prints after
// running — and returns nothing for the no-op shapes: the runner's command echo,
// a missing script, a tool that inspected nothing. The committed fixtures under
// `fixtures/proof-of-work/` hold both halves, and `proof-of-work.unit.test.ts`
// runs every reader against each, so the proof is proven without a scaffold.

/** Strip ANSI colour codes, which a tool may emit even without a TTY. */
export function withoutAnsi(text: string): string {
  return text.replace(/\x1b\[[0-9;]*m/g, '');
}

/**
 * The test files the runner collected, from its summary line: vitest's
 * `Test Files  2 passed (2)`, Jest's `Test Suites: 2 passed, 2 total`. vitest's
 * non-TTY reporter prints no per-file pass line, so the count is the evidence
 * of WHICH tests ran. `undefined` when no summary was printed (nothing collected).
 * vitest colours the summary wherever `CI` is set, so the colour is stripped first.
 */
export function collectedTestFiles(output: string): { passed: number; total: number } | undefined {
  const text = withoutAnsi(output);
  const vitest = /Test Files\s+(\d+) passed \((\d+)\)/.exec(text);
  const jest = /Test Suites:\s+(\d+) passed, (\d+) total/.exec(text);
  const match = vitest ?? jest;
  return match ? { passed: Number(match[1]), total: Number(match[2]) } : undefined;
}

/** One metric vitest's coverage gate refused. */
export interface CoverageThresholdBreach {
  readonly metric: 'lines' | 'functions' | 'statements' | 'branches';
  readonly actual: number;
  readonly threshold: number;
}

/**
 * The metrics vitest's coverage provider refused, from its global-threshold
 * lines (`ERROR: Coverage for lines (85.7%) does not meet global threshold (90%)`).
 *
 * The provider prints them only after the tests passed and coverage was
 * measured (`coverage.reportOnFailure` is off by default), so a failing test,
 * a crash or a missing script yields `[]` — while a bare `/coverage/` matches
 * the `--coverage` flag in pnpm's echo of the script in every one of those.
 */
export function vitestThresholdBreaches(output: string): CoverageThresholdBreach[] {
  const breaches: CoverageThresholdBreach[] = [];
  const re =
    /^ERROR: Coverage for (lines|functions|statements|branches) \((\d+(?:\.\d+)?)%\) does not meet global threshold \((\d+(?:\.\d+)?)%\)$/gm;
  for (const m of withoutAnsi(output).matchAll(re)) {
    breaches.push({
      metric: m[1] as CoverageThresholdBreach['metric'],
      actual: Number(m[2]),
      threshold: Number(m[3]),
    });
  }
  return breaches;
}

/**
 * The total `make test-cover`'s gate refused, from the one line its recipe
 * prints (`Coverage 85.3% is below 90%`), or undefined.
 *
 * The recipe prints it after `go test` passed and `go tool cover` read the
 * profile; make stops at a failing `go test` before reaching it. The recipe line
 * that prints it is `@`-silenced, so make's echo never carries it — unlike
 * `coverage`, which the echoed `-coverprofile=coverage.out` and every
 * `coverage: N% of statements` line of a passing package both contain.
 */
export function goCoverageGateBreach(
  output: string,
): { readonly actual: number; readonly threshold: number } | undefined {
  const m = /^Coverage (\d+(?:\.\d+)?)% is below (\d+)%$/m.exec(withoutAnsi(output));
  return m ? { actual: Number(m[1]), threshold: Number(m[2]) } : undefined;
}

/**
 * Every failed Go test `go test` reported: each `--- FAIL: <name>` line with
 * the indented log lines that follow it without `-v`, as `make test-cover`
 * runs it, which name the assertion that failed. A
 * failure message that shows only the output's tail loses them when the
 * packages after the failing one fill that tail.
 */
export function goTestFailures(output: string): string[] {
  const failures: string[] = [];
  let current: string[] | undefined;
  for (const line of withoutAnsi(output).split('\n')) {
    if (/^\s*--- FAIL: /.test(line)) {
      current = [line];
      failures.push('');
    } else if (current && /^\s{4,}\S/.test(line) && !/^\s*--- (PASS|SKIP): /.test(line)) {
      current.push(line);
    } else {
      current = undefined;
    }
    if (current) failures[failures.length - 1] = current.join('\n');
  }
  return failures;
}

/**
 * Statement hits istanbul recorded for the one file whose path ends in
 * `/<suffix>`, from a `coverage-final.json` report; undefined when the report
 * does not hold that file.
 */
export function istanbulFileStatements(
  report: unknown,
  suffix: string,
): { readonly file: string; readonly statements: number; readonly covered: number } | undefined {
  if (!report || typeof report !== 'object') return undefined;
  const file = Object.keys(report).find((key) => key.endsWith(`/${suffix}`));
  if (file === undefined) return undefined;
  const s = (report as Record<string, { s?: Record<string, number> }>)[file]?.s ?? {};
  const hits = Object.values(s);
  return { file, statements: hits.length, covered: hits.filter((n) => n > 0).length };
}

/** What `openapi-manifest-check` reported, read from its own summary. */
export interface ManifestCoverageSummary {
  /** The count on its `Discovered services …: N` line. */
  readonly discovered: number;
  /** Service paths it listed as `COVERED`. */
  readonly covered: readonly string[];
  /** Service paths it listed as `MISSING`. */
  readonly missing: readonly string[];
  /** It printed its closing all-covered verdict. */
  readonly allCovered: boolean;
}

/**
 * The manifest check's summary, or undefined when it printed none — the
 * script missing, emptied or crashed before discovery. pnpm echoes only the
 * command (`openapi-manifest-check`), never these lines.
 */
export function manifestCoverageSummary(output: string): ManifestCoverageSummary | undefined {
  const text = withoutAnsi(output);
  const count = /^Discovered services with openapi codegen targets: (\d+)$/m.exec(text);
  if (!count) return undefined;
  const listed = (state: string) =>
    [...text.matchAll(new RegExp(`^  ${state}  (\\S+)$`, 'gm'))].map((m) => m[1]!);
  return {
    discovered: Number(count[1]),
    covered: listed('COVERED'),
    missing: listed('MISSING'),
    allCovered: /^All services with openapi codegen targets are covered by the config\.$/m.test(text),
  };
}

/** One message from an `eslint --format json` report. */
export interface EslintMessage {
  readonly filePath: string;
  readonly ruleId: string | null;
  readonly message: string;
  readonly severity: number;
}

/** Every message in an `eslint --format json` report, with the file it is in. */
export function eslintMessages(result: CommandResult): EslintMessage[] {
  return extractJsonArray(result.stdout).flatMap((entry) => {
    if (!entry || typeof entry !== 'object') return [];
    const { filePath, messages } = entry as { filePath?: unknown; messages?: unknown };
    if (typeof filePath !== 'string' || !Array.isArray(messages)) return [];
    return (messages as { ruleId?: unknown; message?: unknown; severity?: unknown }[]).map((m) => ({
      filePath,
      ruleId: typeof m.ruleId === 'string' ? m.ruleId : null,
      message: typeof m.message === 'string' ? m.message : '',
      severity: typeof m.severity === 'number' ? m.severity : 0,
    }));
  });
}

/**
 * Blocks a Go cover profile (`coverage.out`) records for files whose path ends
 * in `/<suffix>`, and how many of them ran; undefined when the profile holds no
 * block of that file — `go test` never measured it.
 */
export function goProfileFileBlocks(
  profile: string,
  suffix: string,
): { readonly blocks: number; readonly covered: number } | undefined {
  let blocks = 0;
  let covered = 0;
  // `<import path>/<file>.go:<start>,<end> <statements> <count>`
  for (const m of profile.matchAll(/^(\S+):\d+\.\d+,\d+\.\d+ \d+ (\d+)$/gm)) {
    if (!m[1]!.endsWith(`/${suffix}`)) continue;
    blocks++;
    if (Number(m[2]) > 0) covered++;
  }
  return blocks === 0 ? undefined : { blocks, covered };
}

/**
 * {@link istanbulFileStatements} over the `coverage-final.json` a component's
 * unit run wrote (`reportsDirectory: './.unit-tests'` in both the website and
 * the worker unit configs); undefined when the run wrote no report.
 */
export async function readUnitCoverageFile(
  componentDir: string,
  suffix: string,
): Promise<ReturnType<typeof istanbulFileStatements>> {
  let text: string;
  try {
    text = await readFile(path.join(componentDir, '.unit-tests', 'coverage-final.json'), 'utf-8');
  } catch {
    return undefined;
  }
  return istanbulFileStatements(JSON.parse(text) as unknown, suffix);
}

/** The HTML pages under a built `dist/`, the way `seo:check` finds them: dot-dirs skipped. */
export async function builtHtmlPages(distDir: string): Promise<string[]> {
  let entries: string[];
  try {
    entries = await readdir(distDir, { recursive: true });
  } catch {
    return [];
  }
  return entries
    .filter((rel) => rel.endsWith('.html'))
    .filter((rel) => !rel.split(path.sep).some((seg) => seg.startsWith('.') || seg === 'node_modules'))
    .sort();
}

/** The summary `seo:check` saves in `.seo/seo-validation-latest.json`. */
export interface SeoReportSummary {
  readonly totalFiles: number;
  readonly totalIssues: number;
  readonly totalWarnings: number;
  /** When the run that wrote it finished (ISO). */
  readonly timestamp: string;
}

/**
 * The summary `seo:check` wrote into a website's `.seo/`, or undefined when
 * it wrote none: the check saves it only after validating at least one page —
 * with no HTML under `dist/` it warns and exits 0 having written nothing.
 */
export async function readSeoReport(websiteDir: string): Promise<SeoReportSummary | undefined> {
  let text: string;
  try {
    text = await readFile(path.join(websiteDir, '.seo', 'seo-validation-latest.json'), 'utf-8');
  } catch {
    return undefined;
  }
  return (JSON.parse(text) as { summary?: SeoReportSummary }).summary;
}

/**
 * The root `astro check` read and the counts on its closing summary
 * (`[check] Getting diagnostics for Astro files in <root>...`, then
 * `Result (209 files): ` and `- 0 errors` / `- 0 warnings` / `- 0 hints`), or
 * undefined when it printed no summary. Both are printed only by a run that got
 * as far as diagnostics, and pnpm's echo carries only `dotenv -- astro check`.
 *
 * The count alone is no proof: pointed at an empty `--root` inside the
 * website, astro still counts every file the website's tsconfig includes (208
 * of 209 in a scaffolded website) and exits 0. The root it names is what
 * differs.
 */
export function astroCheckSummary(output: string):
  | {
      readonly root: string | undefined;
      readonly files: number;
      readonly errors: number;
      readonly warnings: number;
    }
  | undefined {
  const text = withoutAnsi(output);
  const m = /^Result \((\d+) files?\):\s*\n- (\d+) errors?\n- (\d+) warnings?$/m.exec(text);
  if (!m) return undefined;
  const root = /^(?:\S+ )?\[check\] Getting diagnostics for Astro files in (.+?)\.\.\.$/m.exec(text)?.[1];
  return { root, files: Number(m[1]), errors: Number(m[2]), warnings: Number(m[3]) };
}

/** One Lighthouse result `lhci collect` saved as `.lighthouseci/lhr-<ms>-<n>.json`. */
export interface LighthouseRun {
  readonly file: string;
  /** The `<ms>` in the file name: when lhci saved it. */
  readonly savedAt: number;
  readonly requestedUrl: string;
  /** Category id → score (0–1), or null where Lighthouse could not score it. */
  readonly scores: Readonly<Record<string, number | null>>;
  /** The `total-blocking-time` audit's numeric value in ms, or null when it has none. */
  readonly tbtMs: number | null;
  /** `environment.benchmarkIndex`, Lighthouse's measure of the host's speed, or null. */
  readonly benchmarkIndex: number | null;
}

/**
 * The Lighthouse results under a website's `.lighthouseci/` saved at or after
 * `sinceMs`. Only Lighthouse writes these: a missing script, a failed
 * healthcheck or a server that never started leaves none from this run.
 */
export async function readLighthouseRuns(websiteDir: string, sinceMs: number): Promise<LighthouseRun[]> {
  const dir = path.join(websiteDir, '.lighthouseci');
  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    return [];
  }
  const runs: LighthouseRun[] = [];
  for (const name of names.sort()) {
    const m = /^lhr-(\d+)-\d+\.json$/.exec(name);
    if (!m || Number(m[1]) < sinceMs) continue;
    const lhr = JSON.parse(await readFile(path.join(dir, name), 'utf-8')) as {
      requestedUrl?: unknown;
      categories?: Record<string, { score?: unknown }>;
      audits?: Record<string, { numericValue?: unknown }>;
      environment?: { benchmarkIndex?: unknown };
    };
    const tbt = lhr.audits?.['total-blocking-time']?.numericValue;
    const benchmarkIndex = lhr.environment?.benchmarkIndex;
    runs.push({
      file: name,
      savedAt: Number(m[1]),
      requestedUrl: typeof lhr.requestedUrl === 'string' ? lhr.requestedUrl : '',
      scores: Object.fromEntries(
        Object.entries(lhr.categories ?? {}).map(([id, c]) => [
          id,
          typeof c.score === 'number' ? c.score : null,
        ]),
      ),
      tbtMs: typeof tbt === 'number' ? tbt : null,
      benchmarkIndex: typeof benchmarkIndex === 'number' ? benchmarkIndex : null,
    });
  }
  return runs;
}
