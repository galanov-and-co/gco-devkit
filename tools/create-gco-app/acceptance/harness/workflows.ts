/**
 * CI command extraction, resolution & classification, for the governing rule
 * that every CI run step maps to a scaffolded command.
 *
 * THE PROBLEM. A scaffolded `.github/workflows/*.yml` is a THIN CALLER — it
 * carries almost no `run:` steps; it `uses:` a reusable workflow in the devkit
 * (`galanov-and-co/gco-devkit/.github/workflows/gco-*.yml@v1`). The actual
 * checks (`pnpm run lint:tsc`, `make quality`, …) live in those reusable
 * workflows. So a CI check can reference a `package.json` script that the
 * scaffolder never emits, and pure-content tests over the scaffold would never
 * notice.
 *
 * THE §2 RULE this enforces: "every check must be auto-invoked somewhere, and
 * is the SAME command in CI and locally." Concretely for the structure tier: every CI `run:`
 * step that invokes a PROJECT SCRIPT (`pnpm <script>` / `pnpm run <script>` /
 * `pnpm --filter X <script>` / `make <target>`) MUST map to a real script in
 * the right scaffolded `package.json` or a real `Makefile` target. A
 * project-script step with no scaffolded counterpart is a §2 violation.
 *
 * THE PIPELINE (this file):
 *   parse caller workflow
 *     → `extractUses()`        collect every `uses:` reference
 *     → `resolveReusable()`    map a `…/gco-*.yml@v1` ref to its file in the
 *                              devkit checkout, recurse (a reusable workflow
 *                              may itself `uses:` another)
 *     → `collectRunSteps()`    read every reachable workflow, gather `run:`
 *     → `classifyRunStep()`    INFRA vs PROJECT-SCRIPT vs MAKE vs UNKNOWN
 *     → `analyzeScaffoldCi()`  the top-level entry: for one scaffold, do all of
 *                              the above for every generated workflow and
 *                              return the classified step inventory.
 *
 * The CI command mapping structure test then asserts every PROJECT-SCRIPT / MAKE step maps to a
 * real scaffolded script/target — and (the no-op guard) that the analysis
 * actually FOUND and classified `run:` steps, never vacuously passes on zero.
 */

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
// The leaf module, NOT `generate.js` — importing the latter would pull the
// scaffolder and `exec.ts`'s import-time signal handlers into the default
// `pnpm test` graph via every consumer of this file.
import { DEVKIT_ROOT } from './devkit-root.js';
import { HEAVY_CI_GATE } from './heavy-ci-gate.js';

/** A `uses:` reference, plus where it was found. */
export interface UsesRef {
  /** The raw `uses:` value, e.g. `galanov-and-co/gco-devkit/.github/workflows/gco-go-ci.yml@v1`. */
  readonly raw: string;
  /** The workflow file (devkit-relative or scaffold-relative) it appeared in. */
  readonly from: string;
}

/** How a `run:` step was classified. */
export type RunStepKind =
  /** Needs no scaffolded script: install and setup shell, tool installs, and pnpm built-ins or bins that run as written (`pnpm exec`, `pnpm dlx`, `pnpm peers`). run-ci-execution does not execute it. */
  | 'infra'
  /** A `package.json` script (`pnpm run <script>` etc.) — must map to a real script. */
  | 'project-script'
  /** A `make <target>` invocation — must map to a real Makefile target. */
  | 'make'
  /** A `run:` step we could not confidently bucket — surfaced for review, never silently ignored. */
  | 'unknown';

/** One `run:` step extracted from a (caller or reusable) workflow. */
export interface RunStep {
  /** The reusable/caller workflow file this step lives in (absolute path). */
  readonly workflowFile: string;
  /** The job key the step belongs to. */
  readonly job: string;
  /** The step `name:` (or a synthesized one). */
  readonly stepName: string;
  /** The raw `run:` script body. */
  readonly run: string;
  /** Classification (see `RunStepKind`). */
  readonly kind: RunStepKind;
  /**
   * For `project-script` — the script name (e.g. `lint:tsc`).
   * For `make` — the make target (e.g. `quality`).
   * Undefined for `infra` / `unknown`.
   */
  readonly check?: string;
  /**
   * For a `project-script` invoked via `pnpm --filter <pkg> …`, the filter
   * argument — used to resolve WHICH workspace's `package.json` the script
   * must exist in. Undefined when the step runs in a `working-directory`
   * instead (the common case — see `RunStep.workingDirectory`).
   */
  readonly pnpmFilter?: string;
  /**
   * For a `project-script` run with `--if-present`: pnpm skips an absent
   * script, so a component without it is not a missing local command.
   */
  readonly ifPresent?: true;
  /**
   * The job/step `working-directory`, scaffold-relative. The reusable
   * workflows set this per job (`defaults.run.working-directory:
   * ${{ inputs.service-path }}`); after input substitution it names the
   * workspace whose `package.json` a `project-script` step must be in.
   */
  readonly workingDirectory?: string;
}

/** The full CI command analysis for one generated workflow (caller + reachable reusables). */
export interface WorkflowAnalysis {
  /** The generated caller workflow, scaffold-relative (e.g. `.github/workflows/go-api-ci.yml`). */
  readonly callerWorkflow: string;
  /** Every `uses:` reference reached transitively from the caller. */
  readonly usesRefs: readonly UsesRef[];
  /** Reusable-workflow `uses:` that pointed into the devkit and were resolved to a file. */
  readonly resolvedReusables: readonly string[];
  /**
   * Reusable-workflow `uses:` that pointed into the devkit `gco-*.yml` but
   * could NOT be resolved to a file — a dangling reusable-workflow ref, itself
   * a bug the CI command mapping test should fail on.
   */
  readonly unresolvedReusables: readonly string[];
  /** Every `run:` step from the caller + every reachable reusable workflow. */
  readonly runSteps: readonly RunStep[];
}

/** The CI command analysis across ALL of a scaffold's generated workflows. */
export interface ScaffoldCiAnalysis {
  /** Per-caller-workflow analyses. */
  readonly perWorkflow: readonly WorkflowAnalysis[];
  /** Flat list of every `run:` step across every workflow. */
  readonly allRunSteps: readonly RunStep[];
  /** Convenience: only the steps that must map to a scaffolded script/target. */
  readonly projectSteps: readonly RunStep[];
}

// ─── Resolver ────────────────────────────────────────────────────────────────

/**
 * The owner/repo prefix every reusable-workflow `uses:` in a scaffold carries.
 * A `uses:` starting with this is a reusable workflow IN THE DEVKIT — resolve
 * it to a file under `DEVKIT_ROOT`.
 */
const DEVKIT_USES_PREFIX = 'galanov-and-co/gco-devkit/';

/** True for `uses:` values that name a reusable workflow inside the devkit. */
export function isDevkitReusableWorkflow(raw: string): boolean {
  return (
    raw.startsWith(DEVKIT_USES_PREFIX) &&
    raw.includes('/.github/workflows/') &&
    (raw.includes('.yml') || raw.includes('.yaml'))
  );
}

/** True for `uses:` values that name a composite ACTION inside the devkit. */
export function isDevkitAction(raw: string): boolean {
  return (
    raw.startsWith(DEVKIT_USES_PREFIX) && raw.includes('/.github/actions/')
  );
}

/**
 * Resolve a devkit reusable-workflow `uses:` to an absolute file path under
 * the devkit checkout. Strips the `owner/repo/` prefix and the `@ref` suffix:
 *   galanov-and-co/gco-devkit/.github/workflows/gco-go-ci.yml@v1
 *     → <DEVKIT_ROOT>/.github/workflows/gco-go-ci.yml
 *
 * Returns `undefined` for a `uses:` that is not a devkit reusable workflow.
 */
export function resolveReusable(raw: string): string | undefined {
  if (!isDevkitReusableWorkflow(raw)) return undefined;
  const withoutRef = raw.split('@')[0] ?? raw;
  const repoRelative = withoutRef.slice(DEVKIT_USES_PREFIX.length);
  return path.join(DEVKIT_ROOT, repoRelative);
}

// ─── Workflow parsing ────────────────────────────────────────────────────────

interface ParsedWorkflow {
  readonly jobs: Record<string, ParsedJob>;
  /** `on.workflow_call.inputs.<name>.default`, as text: what an input the caller omits holds. */
  readonly inputDefaults: Record<string, string>;
}

interface ParsedJob {
  /** Reusable-workflow `uses:` at job level. */
  readonly uses?: string;
  /** Steps for a normal (non-`uses`) job. */
  readonly steps: ParsedStep[];
  /** Job-level `defaults.run.working-directory`, post-substitution. */
  readonly workingDirectory?: string;
  /** The job's `if:`, as written. */
  readonly if?: string;
}

interface ParsedStep {
  readonly name?: string;
  readonly uses?: string;
  readonly run?: string;
  /** Step-level `working-directory`, post-substitution. */
  readonly workingDirectory?: string;
  /** The step's `if:`, as written. */
  readonly if?: string;
}

/** Read + YAML-parse a workflow file into the shape this analyzer needs. */
async function parseWorkflowFile(absPath: string): Promise<ParsedWorkflow> {
  const text = await readFile(absPath, 'utf-8');
  const doc: unknown = parseYaml(text);
  const jobs: Record<string, ParsedJob> = {};
  if (doc && typeof doc === 'object' && 'jobs' in doc) {
    const rawJobs: unknown = doc.jobs;
    if (rawJobs && typeof rawJobs === 'object') {
      for (const [jobKey, rawJob] of Object.entries(rawJobs)) {
        jobs[jobKey] = parseJob(rawJob);
      }
    }
  }
  return { jobs, inputDefaults: readInputDefaults(doc) };
}

/** `on.workflow_call.inputs.<name>.default` of a reusable workflow's document, each as text. */
function readInputDefaults(doc: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  const record = (v: unknown): Record<string, unknown> | undefined =>
    v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;
  const inputs = record(record(record(record(doc)?.['on'])?.['workflow_call'])?.['inputs']);
  for (const [name, spec] of Object.entries(inputs ?? {})) {
    const value = record(spec)?.['default'];
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') out[name] = String(value);
  }
  return out;
}

/** `${{ inputs.<name> }}`, `inputs.<name>` and their `!` negation: an `if:` that reads one input alone. */
const INPUT_CONDITION = /^(?:\$\{\{\s*)?(!?)\s*inputs\.([A-Za-z0-9_-]+)\s*(?:\}\})?$/;

/**
 * Whether a step or job whose `if:` is `condition` runs, given the reusable's `inputs` (the caller's `with:` over the
 * reusable's defaults). An `if:` that reads one input, bare or in `${{ }}`, possibly negated, is evaluated: an input
 * holding `false`, the empty text or nothing is false, as a boolean input the caller sets `false` (or `"false"`) is.
 * Any other `if:` reads something but inputs (a step's outcome, the event, a matrix value): it is kept, as a step that
 * may run.
 */
export function runsOnInputs(condition: string | undefined, inputs: Record<string, string>): boolean {
  if (condition === undefined) return true;
  // The heavy-CI gate decides whether the suite runs in CI at all, never which of its checks run: read past it, so a
  // gated suite's checks are still mapped as the suite runs them on a dispatch.
  const ungated = condition.trim();
  if (ungated === HEAVY_CI_GATE) return true;
  const prefix = `(${HEAVY_CI_GATE}) && (`;
  const inner = ungated.startsWith(prefix) && ungated.endsWith(')') ? ungated.slice(prefix.length, -1) : ungated;
  const match = INPUT_CONDITION.exec(inner.trim());
  if (match === null) return true;
  const value = inputs[match[2]!];
  const truthy = value !== undefined && value !== '' && value !== 'false';
  return match[1] === '!' ? !truthy : truthy;
}

function parseJob(raw: unknown): ParsedJob {
  if (!raw || typeof raw !== 'object') return { steps: [] };
  const job = raw as Record<string, unknown>;
  const uses = typeof job['uses'] === 'string' ? job['uses'] : undefined;
  const workingDirectory = readDefaultWorkingDir(job['defaults']);
  const condition = typeof job['if'] === 'string' || typeof job['if'] === 'boolean' ? String(job['if']) : undefined;
  const steps: ParsedStep[] = [];
  const rawSteps = job['steps'];
  if (Array.isArray(rawSteps)) {
    for (const rawStep of rawSteps) {
      if (!rawStep || typeof rawStep !== 'object') continue;
      const step = rawStep as Record<string, unknown>;
      steps.push({
        name: typeof step['name'] === 'string' ? step['name'] : undefined,
        uses: typeof step['uses'] === 'string' ? step['uses'] : undefined,
        run: typeof step['run'] === 'string' ? step['run'] : undefined,
        workingDirectory:
          typeof step['working-directory'] === 'string'
            ? step['working-directory']
            : undefined,
        ...(typeof step['if'] === 'string' || typeof step['if'] === 'boolean' ? { if: String(step['if']) } : {}),
      });
    }
  }
  return { uses, steps, workingDirectory, ...(condition !== undefined ? { if: condition } : {}) };
}

/** Pull `defaults.run.working-directory` out of a job's `defaults:` block. */
function readDefaultWorkingDir(defaults: unknown): string | undefined {
  if (!defaults || typeof defaults !== 'object') return undefined;
  const run = (defaults as Record<string, unknown>)['run'];
  if (!run || typeof run !== 'object') return undefined;
  const wd = (run as Record<string, unknown>)['working-directory'];
  return typeof wd === 'string' ? wd : undefined;
}

// ─── Input substitution ──────────────────────────────────────────────────────

/**
 * Substitute `${{ inputs.<name> }}` expressions in a reusable workflow's
 * `working-directory` using the `with:` values the CALLER passed.
 *
 * The reusable workflows write `working-directory: ${{ inputs.service-path }}`
 * (and `website-path`, `e2e-path`, `database-path`). The caller's `with:`
 * supplies the literal (`edge/workers/api`, `website/main`, …). Substituting
 * turns the templated dir into the concrete workspace path so a
 * `project-script` step can be checked against the RIGHT `package.json`.
 *
 * A `working-directory` whose expression we cannot resolve is returned as-is
 * (still useful for diagnostics; the caller decides how strict to be).
 */
export function substituteInputs(
  value: string | undefined,
  inputs: Record<string, string>,
): string | undefined {
  if (value === undefined) return undefined;
  return value.replace(
    // Matches `${{ inputs.<name> }}` and the `${{ inputs.<name> || 'default' }}` fallback form the reusable
    // workflows use for optional path inputs (e.g. `inputs.website-path || 'website'`).
    /\$\{\{\s*inputs\.([A-Za-z0-9_-]+)\s*(?:\|\|\s*'([^']*)')?\s*\}\}/g,
    (whole, name: string, fallback: string | undefined) => {
      const value = inputs[name];
      if (value !== undefined) return value;
      if (fallback !== undefined) return fallback;
      return whole;
    },
  );
}

/** Extract the `with:` map (caller → reusable inputs) from a job definition. */
function readJobWith(rawJob: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!rawJob || typeof rawJob !== 'object') return out;
  const withBlock = (rawJob as Record<string, unknown>)['with'];
  if (withBlock && typeof withBlock === 'object') {
    for (const [k, v] of Object.entries(withBlock)) {
      if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
        out[k] = String(v);
      }
    }
  }
  return out;
}

// ─── Classifier ──────────────────────────────────────────────────────────────

/**
 * Patterns that mark a `run:` step as INFRASTRUCTURE — setup that is NOT a
 * project verification check and so is exempt from the §2 "maps to a scaffolded
 * script" rule. Each is a substring/prefix test against the FIRST meaningful
 * command line of the `run:` body.
 *
 * AMBIGUITY RULE (reported per the task brief): a `run:` body can contain
 * several lines. We classify on the *first non-comment, non-`set` command
 * line*. `pnpm install …` is always infra. `pnpm <script>` / `pnpm run
 * <script>` / `make <target>` are project checks. Anything else — `go install
 * …`, `curl …`, `echo …`, `for …` loops (the e2e health-wait), `corepack …`,
 * `npx <tool>` — is infra IF it matches a known infra pattern, else `unknown`.
 * `unknown` is surfaced (never silently passed) so a reviewer can extend this
 * list deliberately.
 */
const INFRA_PATTERNS: readonly RegExp[] = [
  /^pnpm\s+install\b/, // dependency install
  /^pnpm\s+i\b/,
  /^corepack\b/, // package-manager bootstrap
  /^go\s+install\b/, // Go tool installs (goimports, golangci-lint, oapi-codegen, sqlc)
  /^go\s+mod\s+download\b/,
  /^npm\s+install\b/,
  /^npm\s+ci\b/,
  /^curl\b/, // health-probe / download
  /^for\s+i\b/, // the e2e stack-health wait loop
  /^echo\b/, // GITHUB_OUTPUT / summary writes
  /^if\s+\[/, // shell gating (semgrep/osv summary, override check)
  /^set\s+[-+]/, // `set -o pipefail` etc.
  /^sha256sum\b/,
  /^tar\b/,
  /^mkdir\b/,
  /^ls\b/,
  /^cat\b/,
  /^\{$/, // multi-line `{ … } >> $GITHUB_STEP_SUMMARY`
];

/**
 * Classify one `run:` step. Returns the kind plus, for project/make steps, the
 * resolved check name and (for `pnpm --filter`) the workspace filter.
 */
export function classifyRunStep(run: string): {
  kind: RunStepKind;
  check?: string;
  pnpmFilter?: string;
  ifPresent?: true;
} {
  const firstCmd = firstCommandLine(run);
  if (firstCmd === undefined) return { kind: 'infra' }; // empty / all comments

  // make <target>
  const makeMatch = /^make\s+([A-Za-z0-9:_-]+)/.exec(firstCmd);
  if (makeMatch) {
    return { kind: 'make', check: makeMatch[1] };
  }

  // pnpm — separate `pnpm install` (infra) from `pnpm <script>` (project).
  if (/^pnpm\b/.test(firstCmd)) {
    if (/^pnpm\s+(install|i)\b/.test(firstCmd)) return { kind: 'infra' };
    const parsed = parsePnpmScript(firstCmd);
    if (parsed) return { kind: 'project-script', ...parsed };
    // `pnpm exec <bin>` / `pnpm dlx …` — a bin, not a package.json script.
    // `pnpm peers check` — a pnpm built-in, which runs locally as written.
    // Treated as infra: none needs a scaffolded `scripts` entry.
    if (/^pnpm\s+(exec|dlx|peers)\b/.test(firstCmd)) return { kind: 'infra' };
    // Anything else `pnpm …` we cannot bucket — surface it.
    return { kind: 'unknown' };
  }

  // Known infra shapes.
  for (const re of INFRA_PATTERNS) {
    if (re.test(firstCmd)) return { kind: 'infra' };
  }

  return { kind: 'unknown' };
}

/**
 * Parse a `pnpm …` command line into its script name + optional `--filter`.
 * Recognizes:
 *   pnpm run <script>            → { check: <script> }
 *   pnpm <script>                → { check: <script> }   (pnpm script shorthand)
 *   pnpm --filter <pkg> run? <s> → { check: <s>, pnpmFilter: <pkg> }
 *   pnpm -F <pkg> …              → same
 * Returns undefined for `pnpm install` / `pnpm exec` / `pnpm dlx` (not scripts).
 *
 * KNOWN PNPM SUBCOMMANDS that are NOT scripts — excluded so e.g. `pnpm exec`
 * is never mistaken for a script called `exec`.
 */
const PNPM_NON_SCRIPT_SUBCOMMANDS = new Set([
  'install',
  'i',
  'add',
  'remove',
  'update',
  'exec',
  'dlx',
  'run',
  'recursive',
  'why',
  'list',
  'ls',
  'audit',
  'peers',
]);

function parsePnpmScript(
  cmd: string,
): { check: string; pnpmFilter?: string; ifPresent?: true } | undefined {
  const tokens = cmd.split(/\s+/);
  if (tokens[0] !== 'pnpm') return undefined;

  let i = 1;
  let pnpmFilter: string | undefined;
  let sawRun = false;
  let ifPresent = false;

  // Walk leading flags / `--filter <pkg>` / `run`.
  while (i < tokens.length) {
    const tok = tokens[i];
    if (tok === undefined) break;
    if (tok === '--filter' || tok === '-F') {
      pnpmFilter = tokens[i + 1];
      i += 2;
      continue;
    }
    if (tok.startsWith('--filter=')) {
      pnpmFilter = tok.slice('--filter='.length);
      i += 1;
      continue;
    }
    if (tok === '--if-present') {
      ifPresent = true;
      i += 1;
      continue;
    }
    if (tok === '-r' || tok === '--recursive' || tok.startsWith('-')) {
      // Skip other flags (`-r`, `--silent`, …). A `--workspace-concurrency`
      // VALUE that follows would be consumed as the script below; the scaffold
      // never shapes a CI step that way, so this stays simple.
      i += 1;
      continue;
    }
    if (tok === 'run') {
      sawRun = true;
      i += 1;
      continue;
    }
    break;
  }

  const candidate = tokens[i];
  if (candidate === undefined) return undefined;
  // `pnpm <subcommand>` where subcommand is not a script — only when there was
  // no explicit `run`.
  if (!sawRun && PNPM_NON_SCRIPT_SUBCOMMANDS.has(candidate)) return undefined;

  return {
    check: candidate,
    ...(pnpmFilter ? { pnpmFilter } : {}),
    ...(ifPresent ? { ifPresent: true as const } : {}),
  };
}

/**
 * The first command line of a `run:` body that is neither blank, a `#`
 * comment, nor a bare `set …`/`# shellcheck …` directive. Used so the
 * classifier keys off the real command, not boilerplate.
 */
function firstCommandLine(run: string): string | undefined {
  for (const rawLine of run.split('\n')) {
    const line = rawLine.trim();
    if (line === '') continue;
    if (line.startsWith('#')) continue;
    return line;
  }
  return undefined;
}

// ─── Extraction / traversal ──────────────────────────────────────────────────

/**
 * Collect every `uses:` reference (job-level and step-level) from a single
 * parsed workflow.
 */
function extractUses(parsed: ParsedWorkflow, fromLabel: string): UsesRef[] {
  const refs: UsesRef[] = [];
  for (const job of Object.values(parsed.jobs)) {
    if (job.uses) refs.push({ raw: job.uses, from: fromLabel });
    for (const step of job.steps) {
      if (step.uses) refs.push({ raw: step.uses, from: fromLabel });
    }
  }
  return refs;
}

/**
 * Recursively gather every `run:` step reachable from a workflow FILE, walking
 * `uses:` into devkit reusable workflows. `inputs` carries the caller's `with:`
 * map down so `working-directory` expressions resolve to concrete paths.
 *
 * `seen` guards against a (pathological) reusable-workflow cycle.
 */
async function collectRunStepsFromFile(
  absPath: string,
  fromLabel: string,
  inputs: Record<string, string>,
  seen: Set<string>,
  out: {
    steps: RunStep[];
    usesRefs: UsesRef[];
    resolved: string[];
    unresolved: string[];
  },
): Promise<void> {
  if (seen.has(absPath)) return;
  seen.add(absPath);

  const parsed = await parseWorkflowFile(absPath);
  out.usesRefs.push(...extractUses(parsed, fromLabel));
  // What each `if:` reads: the caller's `with:` over this workflow's input defaults (`runsOnInputs`).
  const conditionInputs = { ...parsed.inputDefaults, ...inputs };

  for (const [jobKey, job] of Object.entries(parsed.jobs)) {
    // A job or step the inputs turn off runs no command: its steps map to no script.
    if (!runsOnInputs(job.if, conditionInputs)) continue;
    // A `uses:` job — recurse into the reusable workflow.
    if (job.uses) {
      const resolved = resolveReusable(job.uses);
      if (resolved) {
        try {
          await readFile(resolved, 'utf-8');
          out.resolved.push(job.uses);
          // The job's `with:` is on the raw job; re-read it from the doc.
          const childInputs = await readReusableJobInputs(absPath, jobKey);
          await collectRunStepsFromFile(
            resolved,
            job.uses,
            childInputs,
            seen,
            out,
          );
        } catch {
          out.unresolved.push(job.uses);
        }
      } else if (isDevkitReusableWorkflow(job.uses)) {
        // Names a devkit reusable workflow but did not resolve — dangling.
        out.unresolved.push(job.uses);
      }
      continue;
    }

    // A normal job — collect its `run:` steps, substituting the working dir.
    const jobWd = substituteInputs(job.workingDirectory, inputs);
    for (const step of job.steps) {
      if (step.run === undefined) continue;
      if (!runsOnInputs(step.if, conditionInputs)) continue;
      const { kind, check, pnpmFilter, ifPresent } = classifyRunStep(step.run);
      const stepWd =
        substituteInputs(step.workingDirectory, inputs) ?? jobWd;
      out.steps.push({
        workflowFile: absPath,
        job: jobKey,
        stepName: step.name ?? '(unnamed step)',
        run: step.run,
        kind,
        ...(check ? { check } : {}),
        ...(pnpmFilter ? { pnpmFilter } : {}),
        ...(ifPresent ? { ifPresent } : {}),
        ...(stepWd ? { workingDirectory: stepWd } : {}),
      });
    }
  }
}

/**
 * Read the `with:` block of a specific `uses:` job from a workflow file — the
 * inputs the caller passes to its reusable workflow.
 */
async function readReusableJobInputs(
  workflowAbsPath: string,
  jobKey: string,
): Promise<Record<string, string>> {
  const text = await readFile(workflowAbsPath, 'utf-8');
  const doc: unknown = parseYaml(text);
  if (doc && typeof doc === 'object' && 'jobs' in doc) {
    const jobs = doc.jobs;
    if (jobs && typeof jobs === 'object') {
      return readJobWith((jobs as Record<string, unknown>)[jobKey]);
    }
  }
  return {};
}

/**
 * Analyze ONE generated caller workflow: parse it, resolve + recurse every
 * reusable-workflow `uses:`, and return the classified `run:`-step inventory.
 *
 * @param scaffoldDir absolute scaffold project root.
 * @param callerRelPath the caller workflow, scaffold-relative
 *   (e.g. `.github/workflows/go-api-ci.yml`).
 */
export async function analyzeWorkflow(
  scaffoldDir: string,
  callerRelPath: string,
): Promise<WorkflowAnalysis> {
  const callerAbs = path.join(scaffoldDir, callerRelPath);
  const out = {
    steps: [] as RunStep[],
    usesRefs: [] as UsesRef[],
    resolved: [] as string[],
    unresolved: [] as string[],
  };
  await collectRunStepsFromFile(callerAbs, callerRelPath, {}, new Set(), out);
  return {
    callerWorkflow: callerRelPath,
    usesRefs: out.usesRefs,
    resolvedReusables: out.resolved,
    unresolvedReusables: out.unresolved,
    runSteps: out.steps,
  };
}

/**
 * The entry point: analyze EVERY generated `.github/workflows/*.yml` in a
 * scaffold. Returns per-workflow analyses plus a flat, deduped step inventory.
 */
export async function analyzeScaffoldCi(
  scaffoldDir: string,
): Promise<ScaffoldCiAnalysis> {
  const { readdir } = await import('node:fs/promises');
  const workflowsDir = path.join(scaffoldDir, '.github', 'workflows');
  let entries: string[] = [];
  try {
    entries = (await readdir(workflowsDir)).filter(
      (f) => f.endsWith('.yml') || f.endsWith('.yaml'),
    );
  } catch {
    entries = [];
  }
  entries.sort();

  const perWorkflow: WorkflowAnalysis[] = [];
  for (const file of entries) {
    perWorkflow.push(
      await analyzeWorkflow(scaffoldDir, `.github/workflows/${file}`),
    );
  }
  const allRunSteps = perWorkflow.flatMap((w) => w.runSteps);
  const projectSteps = allRunSteps.filter(
    (s) => s.kind === 'project-script' || s.kind === 'make',
  );
  return { perWorkflow, allRunSteps, projectSteps };
}

// ─── Scaffold script / make-target lookup ────────────────────────────────────

/**
 * Locate the `package.json` whose `scripts` a `project-script` step must
 * resolve against. Resolution order:
 *  1. `pnpmFilter` — map the workspace-filter argument to a package dir.
 *  2. `workingDirectory` — the (input-substituted) job working dir.
 *  3. fall back to the scaffold root `package.json`.
 *
 * Returns the package.json path scaffold-relative, or undefined when the
 * filter/dir cannot be mapped (the caller then reports an unresolved step).
 */
export function packageJsonForStep(
  step: RunStep,
  workspaceByFilter: ReadonlyMap<string, string>,
): string | undefined {
  if (step.pnpmFilter) {
    const dir = workspaceByFilter.get(step.pnpmFilter);
    return dir ? joinPkg(dir) : undefined;
  }
  if (step.workingDirectory) {
    // A still-templated dir (unresolved `${{ … }}`) is not usable.
    if (step.workingDirectory.includes('${{')) return undefined;
    return joinPkg(step.workingDirectory);
  }
  return 'package.json';
}

function joinPkg(dir: string): string {
  return dir === '.' || dir === '' ? 'package.json' : `${dir}/package.json`;
}

/**
 * True when a working-directory still contains an unresolved `${{ … }}`
 * expression after input substitution — i.e. a MATRIX-parameterized step
 * (`${{ matrix.website-path }}`, `${{ matrix.path }}`). Such a step runs once
 * per matrix entry; the mapping check resolves it against the relevant set of
 * scaffolded workspaces rather than a single dir.
 */
export function isMatrixWorkingDir(workingDirectory: string | undefined): boolean {
  return workingDirectory?.includes('${{') ?? false;
}

/**
 * Resolve a `project-script` / `make` step to the concrete list of scaffold
 * directories whose `package.json` / `Makefile` MUST contain its check.
 *
 * Cases:
 *  - `pnpm --filter <pkg>` → the single dir of that workspace package.
 *  - a concrete `working-directory` → that single dir.
 *  - a MATRIX working dir (`${{ matrix.* }}`) → EVERY workspace dir in
 *    `matrixCandidateDirs` (the caller supplies the relevant set — e.g. all
 *    `website/*` for an e2e `matrix.website-path` step, all release-please
 *    package dirs for a `matrix.path` step). The step must map in each.
 *  - no working dir → the scaffold root (`.`).
 *
 * Returns directory paths scaffold-relative (`.` for root).
 */
export function resolveStepDirs(
  step: RunStep,
  workspaceByFilter: ReadonlyMap<string, string>,
  matrixCandidateDirs: readonly string[],
): string[] {
  if (step.pnpmFilter) {
    const dir = workspaceByFilter.get(step.pnpmFilter);
    return dir ? [dir] : [];
  }
  const wd = step.workingDirectory;
  if (wd === undefined) return ['.'];
  if (isMatrixWorkingDir(wd)) return [...matrixCandidateDirs];
  return [wd];
}
