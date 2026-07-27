/**
 * T3 (full-execution) helpers — the §6.4 "did real work" parsers for the
 * execution-tier checks, plus the scenario→check matrix (execution plan §6.2,
 * §6.3, §6.4, §6.7).
 *
 * T3 runs Phases 2 & 3 for every check the §6.3 table tags T3. A check that
 * exits 0 having scanned/linted/tested NOTHING is a false pass — every T3 no-op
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
 * the §6.4 no-op signal — the caller asserts `> 0`.
 */

import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import type { CommandResult } from './exec.js';
import { extractJson } from './exec.js';
import type { Scenario } from '../scenarios.js';

// ─── Path conventions (mirror the scaffolder) ────────────────────────────────

/** Project-relative directory of a frontend component. */
export function frontendDir(name: string): string {
  return `frontend/${name}`;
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

// ─── §6.4 no-op proof: lint ──────────────────────────────────────────────────

/**
 * Count the files an `eslint`/`stylelint` run inspected. eslint's default
 * formatter prints one path header per file with findings, but a CLEAN run
 * prints nothing — so for a clean positive we cannot read file count from the
 * default formatter. Instead a T3 lint positive runs with `--format json`,
 * which emits one array element PER LINTED FILE regardless of findings; this
 * parser reads that array length.
 *
 * Returns 0 when no JSON report is found (the §6.4 no-op signal).
 */
export function countEslintFiles(result: CommandResult): number {
  // eslint json: [{ filePath, messages, ... }, ...] — one per linted file.
  return extractJsonArray(result.output).filter(
    (e) => e && typeof e === 'object' && 'filePath' in e,
  ).length;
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

/**
 * Extract the first top-level JSON ARRAY embedded anywhere in a (possibly
 * multi-line, mixed) text blob — the shape eslint / stylelint `--format json`
 * emit. Scans for a balanced `[ … ]` (bracket-depth aware, string-literal
 * aware) and parses it. Returns `[]` when none is found.
 */
function extractJsonArray(text: string): unknown[] {
  const start = text.indexOf('[');
  if (start === -1) return [];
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
          return Array.isArray(parsed) ? parsed : [];
        } catch {
          return [];
        }
      }
    }
  }
  return [];
}

/**
 * Count the files a `svelte-check` (the scaffolded `lint:svelte`) run
 * type-checked — the §6.4 "did real work" denominator for the Svelte island
 * type gate. svelte-check 4.x, when its stdout is NOT a TTY (every harness
 * spawn), emits a machine-style summary line:
 *   `<ms> COMPLETED <files> FILES <errors> ERRORS <warnings> WARNINGS <n> FILES_WITH_PROBLEMS`
 * The `<files>` figure is the total number of files svelte-check inspected. A
 * fallback matches the human summary (`... in N files`). Returns 0 when neither
 * form is present — itself the no-op signal (svelte-check inspected nothing).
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
 * `.go` source" — see `countGoSources` in `t2.ts`. This helper instead proves
 * the lint *ran* by detecting golangci-lint's own banner / summary in output.
 */
export function golangciLintRan(result: CommandResult): boolean {
  return /golangci-lint|0 issues|level=|\bissues?\b/i.test(result.output);
}

// ─── §6.4 no-op proof: test runners ──────────────────────────────────────────

// NOTE (mobile/Jest, §6.4): the `numTotalTests` denominator for Jest is read by
// the SAME `countTotalTests` (in `exec.ts`) the Vitest checks use — both runners
// expose a top-level `numTotalTests` in their `--json` / `--reporter=json`
// output, and `extractJson` finds the report as the first balanced `{…}` on
// stdout (Jest writes its human summary + coverage table to stderr, so stdout is
// the clean JSON document). Verified against `jest --json` on the mobile scaffold
// in `t3-mobile-checks`. No Jest-specific counter is therefore needed.

/**
 * Count the tests a SPECIFIC test file contributed to a vitest/Jest JSON
 * reporter run. Unlike `countTotalTests` (a suite-wide `numTotalTests`), this
 * attributes the count to the one file whose reported path ends with
 * `fileSuffix`.
 *
 * This is the §6.4 no-op proof for a check whose vacuity hides INSIDE an
 * otherwise-green suite: a suite-wide `numTotalTests > 0` stays true even when
 * one file is silently never collected. The `.svelte` island's co-located unit
 * test is exactly that case — if `@testing-library/svelte` / the vitest svelte
 * plugin stops picking up `.svelte` component tests, the suite still reports
 * dozens of tests while the island test contributes zero. Reads
 * `testResults[].name` (absolute path) + `assertionResults[]`. Returns 0 when
 * the file is absent from the report (not collected — the no-op signal).
 */
export function countTestsForFile(
  result: CommandResult,
  fileSuffix: string,
): number {
  const parsed = extractJson(result.stdout);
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
 * Count `@smoke`-tagged Playwright tests from a Playwright JSON report. The
 * F7 bug was `test:e2e:smoke` matching ZERO tests because no `@smoke` tag
 * existed; this counts the tests Playwright actually SELECTED (every suite/spec
 * in the JSON report after the `--grep @smoke` filter). Returns 0 when no
 * report parses.
 */
export function countPlaywrightTests(result: CommandResult): number {
  const parsed = extractJson(result.stdout);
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

// ─── §6.4 no-op proof: bundle-size:check ─────────────────────────────────────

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

// ─── §6.4 no-op proof: semgrep ───────────────────────────────────────────────

/**
 * Read the count of files semgrep scanned from a `semgrep.json` report blob.
 * semgrep's JSON output carries `paths.scanned` — the resolved scan-paths. An
 * empty `paths.scanned` is the §6.4 "scanned nothing" no-op. Returns 0 when no
 * parseable report or scanned list is found.
 */
export function countSemgrepScanned(reportJson: unknown): number {
  if (!reportJson || typeof reportJson !== 'object') return 0;
  const paths = (reportJson as { paths?: unknown }).paths;
  if (!paths || typeof paths !== 'object') return 0;
  const scanned = (paths as { scanned?: unknown }).scanned;
  return Array.isArray(scanned) ? scanned.length : 0;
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
 * why the T3 check is worth more than the code review that read past it twice.
 */
export function withoutCommandEcho(output: string): string {
  return output
    .split('\n')
    .filter((line) => !/^\s*\$ /.test(line))
    .join('\n');
}

// ─── §6.4 no-op proof: scan:secrets:history ──────────────────────────────────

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

// ─── §6.4 no-op proof: codegen-check ─────────────────────────────────────────

/**
 * Count regular files under a directory (recursively). The §6.4 codegen-check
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

// ─── §6.4 no-op proof: performance:page-weight ───────────────────────────────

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
 * Read the newest `.performance/page-weight-*.json` under a frontend directory.
 *
 * The JSON report, never the printed table: the table's columns are presentation
 * (they changed twice in this plan alone) and parsing them couples a proof to
 * formatting. The report is the tool's own machine-readable output and carries
 * the per-island attribution the table only summarizes.
 *
 * Newest by MTIME rather than by filename — the filename timestamp has one-second
 * resolution, so two runs inside the same second would tie.
 *
 * @param frontendPath - absolute path of the frontend component directory
 * @throws when no report exists — a missing report means the check never ran,
 *   which every caller wants as a loud failure rather than a skipped assertion.
 */
export async function readNewestPageWeightReport(
  frontendPath: string,
): Promise<PageWeightReport> {
  const reportDir = path.join(frontendPath, '.performance');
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
      `No .performance/page-weight-*.json under ${frontendPath} — ` +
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

/** The report entry for one page path, or `undefined` when it was not analyzed. */
export function pageWeightPage(
  report: PageWeightReport,
  pagePath: string,
): PageWeightPage | undefined {
  return report.pages.find((page) => page.pagePath === pagePath);
}

// ─── Scenario → check matrix (§6.7 required deliverable) ──────────────────────

/** A single check a scenario exercises at T3. */
export interface T3Check {
  /** Stable id, e.g. `frontend:main:build`. */
  readonly id: string;
  /** The check family — groups the §6.3 rows. */
  readonly family:
    | 'root'
    | 'frontend'
    | 'worker'
    | 'go'
    | 'mobile'
    | 'e2e'
    | 'lefthook';
  /** The component instance the check belongs to (for per-instance asserts). */
  readonly instance?: string;
}

/**
 * The scenario→check matrix (§6.7). Pure function of a scenario's shape — maps
 * each scenario to the concrete set of T3 checks it exercises, including
 * per-instance entries for multi-* scenarios. This is the data structure §6.7
 * names as a required deliverable; the T3 test files iterate it and the
 * `t3-scenario-matrix` test asserts it directly.
 */
export function scenarioCheckMatrix(scenario: Scenario): T3Check[] {
  const checks: T3Check[] = [];

  // Root-level checks — present for every scenario that has a worker/go (the
  // openapi family) or always (deps:overrides:check, scan:*).
  const hasWorkerOrGo = scenario.components.some(
    (c) => c.type === 'worker' || c.type === 'go',
  );
  checks.push({ id: 'root:deps:overrides:check', family: 'root' });
  checks.push({ id: 'root:scan:semgrep', family: 'root' });
  checks.push({ id: 'root:scan:osv', family: 'root' });
  // The secret-scan family. The check `t3-root-checks` actually EXECUTES is
  // `scan:secrets:history` — the mode every CI gate runs — not `scan:secrets`,
  // which is `dir` mode and explicitly not a gate (scan-contract.md §2: measured,
  // `dir` exits 0 on a credential that was committed and removed in the next
  // commit, which `git` catches). This registry is consumed by
  // `t3-scenario-matrix` for SHAPE assertions only; it makes nothing execute, so
  // it is bookkeeping for that pair, never a substitute for it.
  checks.push({ id: 'root:scan:secrets', family: 'root' });
  checks.push({ id: 'root:gco-doctor', family: 'root' });
  checks.push({ id: 'root:commitlint', family: 'root' });
  if (hasWorkerOrGo) {
    checks.push({ id: 'root:openapi:codegen:check', family: 'root' });
    checks.push({ id: 'root:openapi:manifest:check', family: 'root' });
  }

  for (const comp of scenario.components) {
    if (comp.type === 'frontend') {
      const i = comp.name;
      for (const c of [
        'build',
        'format:check',
        'lint:css',
        'lint:code',
        'lint:astro',
        'test:unit',
        'test:integration',
        'a11y',
        'vrt:check',
        'seo:check',
        'performance:page-weight',
        'performance:lighthouse',
      ]) {
        checks.push({ id: `frontend:${i}:${c}`, family: 'frontend', instance: i });
      }
    } else if (comp.type === 'worker') {
      const i = comp.name;
      for (const c of [
        'build',
        'format:check',
        'lint:code',
        'openapi:codegen:check',
        'test:unit',
        'test:integration',
        'bundle-size:check',
      ]) {
        checks.push({ id: `worker:${i}:${c}`, family: 'worker', instance: i });
      }
    } else if (comp.type === 'go') {
      const i = comp.name;
      for (const c of [
        'fmt-check',
        'lint',
        'openapi-codegen-check',
        'test-cover',
      ]) {
        checks.push({ id: `go:${i}:${c}`, family: 'go', instance: i });
      }
    } else if (comp.type === 'mobile') {
      const i = comp.name;
      // The T3 mobile checks (t3-mobile-checks): format:check, lint:code
      // (eslint composition + local/test-filename-pattern), test:unit (Jest,
      // + architecture fitness). `lint:tsc` lives in T2 (typecheck tier), not
      // duplicated here; native builds / Maestro E2E / expo-doctor are
      // documented exemptions (see t3-mobile-checks header §6.7).
      for (const c of ['format:check', 'lint:code', 'test:unit']) {
        checks.push({ id: `mobile:${i}:${c}`, family: 'mobile', instance: i });
      }
    }
  }

  // e2e — the Playwright smoke workspace is emitted for scenarios with an HTTP
  // component (frontend/worker/go); a mobile-only project has no HTTP target,
  // so `test:e2e` is not claimed there. format/lint ride along on every
  // scenario that emits the e2e workspace.
  const hasHttp = scenario.components.some((c) => c.type !== 'mobile');
  if (hasHttp) {
    checks.push({ id: 'e2e:test:e2e', family: 'e2e' });
  }
  checks.push({ id: 'e2e:format:check', family: 'e2e' });
  checks.push({ id: 'e2e:lint:code', family: 'e2e' });

  return checks;
}

/** Flatten the matrix across every scenario — for the matrix-coverage test. */
export function fullCheckMatrix(
  scenarios: readonly Scenario[],
): Map<string, T3Check[]> {
  const out = new Map<string, T3Check[]>();
  for (const s of scenarios) out.set(s.slug, scenarioCheckMatrix(s));
  return out;
}
