/**
 * UNIT — the release deploy reusable routes by CONTENT, not by NAME,
 * and every deploy step is gated on that routing decision.
 *
 * WHY THIS FILE EXISTS. Two bugs lived on the production release path of
 * `gco-release-deploy-staging.yml` and were invisible to every existing test,
 * because nothing in this repo executes a workflow:
 *
 *   BUG 1 — no deployability guard. `Deploy Workers service` was gated only on
 *     `steps.type.outputs.type == 'node'`. A released *library* (a `package.json`
 *     with no `wrangler.toml` — e.g. `packages/iam`) was therefore artifact-
 *     verified, extracted, and handed to `wrangler deploy`. The release goes red
 *     on a path that was never meant to deploy.
 *
 *   BUG 2 — the frontend predicate assumed a nested path. `Detect frontend mode`
 *     was gated on `startsWith(inputs.service-path, 'frontend/')`, so a FLAT
 *     `frontend` (gco-iam's shape) skipped mode detection entirely and was
 *     classified by NAME rather than by what the path CONTAINS. Routing must key on
 *     the presence of `src/config/frontend-mode.ts`, never on the path's shape.
 *
 * THE TRAP THIS FILE ALSO GUARDS. Every frontend now carries a `wrangler.toml`
 * (`switch-frontend-mode.ts` generates one for BOTH modes), and static and
 * ssr-workers frontends deploy the same way — a single `wrangler deploy --env <env>`
 * via `deploy-workers`. So the routing collapsed to three targets: the classification
 * step emits `docker | workers | skip` (there is no separate `static` target). But
 * `frontend-mode.ts` stays the AUTHORITATIVE frontend classifier — probed by FILE,
 * BEFORE `wrangler.toml` — because it is what validates the declared mode (an unknown
 * mode must `::error::`, not deploy silently). `wrangler.toml` is consulted only as a
 * FALLBACK, for a non-frontend worker. So the guard below does not merely assert
 * "a wrangler.toml check exists": it asserts the frontend probe is by FILE and comes
 * FIRST.
 *
 * That last one is a BRANCH-order assertion, read off the `[[ -f … ]]` tests (with
 * simple `VAR=…` assignments expanded first) — not off where a filename is first
 * mentioned. A script that hoists `MODE_FILE=…` to the top and then tests
 * `wrangler.toml` first mentions the mode file earlier while behaving backwards; a
 * first-mention check passes it, which is a guard that guards nothing.
 * `REVERSED_BRANCH_SCRIPT` below is exactly that shape, and it must fail.
 *
 * Per `devkit/rules/acceptance-suite.md` §1, a positive without a negative is
 * the vacuous-pass shape this suite exists to catch — so every guard here is a pure
 * function, exercised against the REAL devkit reusables (positive) AND against an
 * inlined reconstruction of the pre-fix workflow (negative). If a guard cannot fail
 * the old bug, it is not a guard.
 *
 * No scaffold generation: these assertions read the devkit reusables straight from
 * `DEVKIT_ROOT`. Most of the file is a few milliseconds of file reads; the OTA
 * lane's build-mode describe also runs one step's script under `bash`, once per
 * `environment` row, eleven short processes in all.
 *
 * WHY `.unit.test.ts`. That last paragraph is the whole argument: this file
 * tests DEVKIT, not the scaffolder. As a `structure-…acceptance.test.ts` it ran only
 * when someone invoked the acceptance suite by hand, and no CI workflow does —
 * so two bugs on the production release path were guarded by a suite nothing
 * triggers. Under the default config it gates every PR instead.
 * `harness/devkit-root.js` is imported DIRECTLY rather than through
 * `harness/index.js`, which would pull `capabilities`, `shared-scaffolds` and
 * `live-stack` into a run that declares no `GCO_ACCEPTANCE_CAPS`.
 */

import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEVKIT_ROOT } from '../harness/devkit-root.js';

// ─── Types ────────────────────────────────────────────────────────────────────

interface WorkflowStep {
  readonly name: string;
  readonly id?: string;
  readonly if?: string;
  readonly uses?: string;
  readonly run?: string;
}

interface WorkflowInput {
  readonly required: boolean;
  readonly default: unknown;
  readonly type: unknown;
}

interface Reusable {
  readonly file: string;
  readonly raw: string;
  readonly inputs: ReadonlyMap<string, WorkflowInput>;
  /** Workflow-level `concurrency:` block, if any. */
  readonly concurrency?: { group?: string; cancelInProgress?: unknown };
  /** Steps of every job, flattened, in document order. */
  readonly steps: readonly WorkflowStep[];
}

// ─── Parsing ──────────────────────────────────────────────────────────────────

function asRecord(v: unknown): Record<string, unknown> | undefined {
  return v && typeof v === 'object' && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : undefined;
}

function str(v: unknown): string | undefined {
  return typeof v === 'string' ? v : undefined;
}

function parseReusable(file: string, raw: string): Reusable {
  const doc = asRecord(parseYaml(raw));
  const wc = asRecord(asRecord(doc?.['on'])?.['workflow_call']);

  const inputs = new Map<string, WorkflowInput>();
  for (const [name, spec] of Object.entries(asRecord(wc?.['inputs']) ?? {})) {
    const s = asRecord(spec);
    inputs.set(name, {
      required: s?.['required'] === true,
      default: s?.['default'],
      type: s?.['type'],
    });
  }

  const rawConcurrency = asRecord(doc?.['concurrency']);
  const concurrency = rawConcurrency
    ? {
        group: str(rawConcurrency['group']),
        cancelInProgress: rawConcurrency['cancel-in-progress'],
      }
    : undefined;

  const steps: WorkflowStep[] = [];
  for (const rawJob of Object.values(asRecord(doc?.['jobs']) ?? {})) {
    const jobSteps = asRecord(rawJob)?.['steps'];
    if (!Array.isArray(jobSteps)) continue;
    for (const rawStep of jobSteps) {
      const s = asRecord(rawStep);
      if (!s) continue;
      steps.push({
        name: str(s['name']) ?? '(unnamed)',
        ...(str(s['id']) ? { id: str(s['id'])! } : {}),
        // Every `if:` in these workflows is an expression string — `if: ${{ … }}`
        // included. A non-string `if:` would be a bare literal, which no guard here
        // is about.
        ...(str(s['if']) !== undefined ? { if: str(s['if'])! } : {}),
        ...(str(s['uses']) ? { uses: str(s['uses'])! } : {}),
        ...(str(s['run']) ? { run: str(s['run'])! } : {}),
      });
    }
  }

  return { file, raw, inputs, ...(concurrency ? { concurrency } : {}), steps };
}

async function loadReusable(fileName: string): Promise<Reusable> {
  const abs = path.join(DEVKIT_ROOT, '.github', 'workflows', fileName);
  return parseReusable(fileName, await readFile(abs, 'utf-8'));
}

// ─── Guards (pure — each is exercised positive AND negative) ───────────────────

/** Bug 2's tombstone: the path predicate must appear in NO `if:` in the file. */
const SERVICE_PATH_PREDICATE_RE = /startsWith\(\s*inputs\.service-path/;

/** Every `if:` that still routes on the OLD signals instead of the routing step. */
function staleRoutingPredicates(wf: Reusable): string[] {
  const stale: string[] = [];
  for (const step of wf.steps) {
    const cond = step.if;
    if (cond === undefined) continue;
    if (SERVICE_PATH_PREDICATE_RE.test(cond)) {
      stale.push(`${step.name}: path predicate '${cond}'`);
    }
    if (cond.includes('steps.type.outputs.type')) {
      stale.push(`${step.name}: service-type gate '${cond}'`);
    }
    if (cond.includes('steps.frontend-mode.')) {
      stale.push(`${step.name}: frontend-mode gate '${cond}'`);
    }
  }
  return stale;
}

/**
 * Bug 1's tombstone: EVERY step downstream of the routing step must be gated on
 * the routing decision. A deploy step with no `if:` — or one that never mentions
 * `steps.route.outputs.target` — is exactly the shape that shipped a library to
 * `wrangler deploy`.
 */
function ungatedStepsAfterRouting(wf: Reusable, routeStepId: string): string[] {
  const routeIdx = wf.steps.findIndex((s) => s.id === routeStepId);
  if (routeIdx === -1) return ['(no routing step at all)'];
  return wf.steps
    .slice(routeIdx + 1)
    .filter((s) => !s.if?.includes(`steps.${routeStepId}.outputs.target`))
    .map((s) => `${s.name}: if=${s.if ?? '(none)'}`);
}

/**
 * Expand simple `VAR="…"` assignments so that a `[[ -f "$VAR" ]]` TEST names the file
 * it probes. Without this, `branchOrder` below would be checking where a variable is
 * *mentioned* rather than where the branch that uses it *sits* — and a script that
 * hoists `MODE_FILE=…` to the top would pass the order check no matter which branch
 * actually runs first. That is a guard that guards nothing.
 *
 * `$SERVICE_PATH` comes from the step `env:` and is never assigned in-script, so it
 * stays literal — harmless, since only the trailing filename is inspected.
 */
function expandAssignments(script: string): string {
  const vars = new Map<string, string>();
  const out: string[] = [];
  for (const line of script.split('\n')) {
    const assignment = /^\s*([A-Za-z_][A-Za-z0-9_]*)="?([^"\n]*)"?\s*$/.exec(line);
    if (assignment && !line.includes('[[')) {
      vars.set(assignment[1]!, assignment[2]!);
      out.push(line);
      continue;
    }
    let expanded = line;
    for (const [name, value] of vars) {
      expanded = expanded.split(`"$${name}"`).join(`"${value}"`);
      expanded = expanded.split(`$${name}`).join(value);
    }
    out.push(expanded);
  }
  return out.join('\n');
}

/**
 * The ORDER OF THE BRANCHES, read off the `[[ -f … ]]` tests themselves — not off the
 * first textual mention of a filename anywhere in the script.
 *
 * Returns one entry per file-existence test, in source order: `'frontend-mode'`,
 * `'wrangler'`, `'dockerfile'`, or `unresolved:<line>` when a test probes something this guard cannot
 * name (which fails the assertion loudly rather than passing vacuously).
 */
function branchOrder(script: string): string[] {
  const order: string[] = [];
  for (const line of expandAssignments(script).split('\n')) {
    if (!/\[\[\s*-f\s/.test(line)) continue;
    if (line.includes('frontend-mode.ts')) order.push('frontend-mode');
    else if (line.includes('wrangler.toml')) order.push('wrangler');
    else if (/\/Dockerfile"?\s*\]\]/.test(line)) order.push('dockerfile');
    else order.push(`unresolved:${line.trim()}`);
  }
  return order;
}

/**
 * The routing script must classify by CONTENT: probe the frontend by file FIRST, fall
 * back to `wrangler.toml`, and emit the three targets (`docker | workers | skip`).
 *
 * WHY THE ORDER IS LOAD-BEARING. Every frontend now carries a `wrangler.toml` (both modes
 * generate one) and both deploy the same way (`wrangler deploy --env <env>` via
 * `deploy-workers`) — so the wrangler.toml FALLBACK would also classify a frontend as
 * `workers`, the same target. The order still matters because `frontend-mode.ts` is what
 * VALIDATES the declared mode: probed first, an unknown/corrupt mode `::error::`s and
 * stops the release; reached only via the wrangler.toml fallback, that same broken
 * frontend would deploy silently, unvalidated. `frontend-mode.ts` is the authority on a
 * frontend; `wrangler.toml` is only ever the fallback for a NON-frontend worker. This is
 * the regression the standing guard exists to catch.
 */
function routingScriptProblems(script: string): string[] {
  const problems: string[] = [];
  const order = branchOrder(script);
  const modeIdx = order.indexOf('frontend-mode');
  const wranglerIdx = order.indexOf('wrangler');

  if (modeIdx === -1) problems.push('never probes src/config/frontend-mode.ts');
  if (wranglerIdx === -1) problems.push('never probes wrangler.toml');
  for (const entry of order) {
    if (entry.startsWith('unresolved:')) {
      problems.push(
        `a file-existence test does not name the file it probes (${entry.slice(11)}) — ` +
          'branch order cannot be verified',
      );
    }
  }
  const dockerfileIdx = order.indexOf('dockerfile');
  if (dockerfileIdx === -1) {
    problems.push(
      'never probes Dockerfile — a Postgres database package (package.json and Dockerfile, no go.mod) ' +
        'would route to skip, and a database-only release would deploy nothing',
    );
  } else if (dockerfileIdx < modeIdx || dockerfileIdx < wranglerIdx) {
    problems.push(
      'the Dockerfile BRANCH is tested before the frontend-mode.ts or wrangler.toml branch — a frontend or ' +
        'a worker carries a Dockerfile too, and would route to docker',
    );
  }
  if (modeIdx !== -1 && wranglerIdx !== -1 && wranglerIdx < modeIdx) {
    problems.push(
      'the wrangler.toml BRANCH is tested BEFORE the frontend-mode.ts branch — a frontend ' +
        '(which now always carries a wrangler.toml) would be classified via the fallback ' +
        'without validating its declared mode, so an unknown/corrupt mode would deploy ' +
        'silently instead of ::error::-ing. frontend-mode.ts is the authority; wrangler.toml ' +
        'is the fallback.',
    );
  }
  for (const target of ['docker', 'workers', 'skip']) {
    if (!new RegExp(`TARGET=${target}\\b`).test(script)) {
      problems.push(`never emits TARGET=${target}`);
    }
  }
  if (!script.includes('modes/static')) problems.push('never greps modes/static');
  if (!script.includes('modes/ssr-workers')) {
    problems.push('never greps modes/ssr-workers');
  }
  if (!/::error::.*[Uu]nknown frontend mode/.test(script)) {
    problems.push('no ::error:: on an unknown frontend mode');
  }
  if (!script.includes('target=$TARGET')) problems.push('never writes the target output');
  return problems;
}

// ─── Negative fixture — the pre-fix workflow, reconstructed ────────────────────

/**
 * `gco-release-deploy-staging.yml` AS IT WAS before the fix (both bugs live).
 * Every guard above must reject it. This is the suite's negative phase: a
 * guard that cannot fail the known-bad input is not a guard.
 */
const BUGGY_WORKFLOW = `
name: Shared Release - Deploy Staging
on:
  workflow_call:
    inputs:
      service-path:
        required: true
        type: string
jobs:
  deploy:
    runs-on: ubuntu-latest
    steps:
      - name: Detect service type
        id: type
        run: echo "type=node" >> "$GITHUB_OUTPUT"
      - name: Detect frontend mode
        id: frontend-mode
        if: steps.type.outputs.type == 'node' && startsWith(inputs.service-path, 'frontend/')
        run: |
          if grep -q 'modes/static' "$SERVICE_PATH/src/config/frontend-mode.ts"; then
            echo "mode=static" >> "$GITHUB_OUTPUT"
          else
            echo "mode=ssr-workers" >> "$GITHUB_OUTPUT"
          fi
      - name: Deploy Workers service
        if: steps.type.outputs.type == 'node' && steps.frontend-mode.outputs.mode != 'static'
        uses: galanov-and-co/gco-devkit/.github/actions/deploy-workers@v1
`;

/**
 * The NAIVE fix for bug 1: guard on `wrangler.toml` alone, with no frontend
 * probe at all. It looks correct — every frontend has a wrangler.toml, so it even routes them to `workers`. But it never
 * probes `frontend-mode.ts`, so it never validates the declared mode: an unknown or
 * corrupt mode deploys silently instead of `::error::`-ing.
 */
const NAIVE_ROUTING_SCRIPT = `
if [[ "$SERVICE_TYPE" == "go" ]]; then
  TARGET=docker
elif [[ -f "$SERVICE_PATH/wrangler.toml" ]]; then
  TARGET=workers
else
  TARGET=skip
fi
echo "target=$TARGET" >> "$GITHUB_OUTPUT"
`;

/**
 * The regression this file's order check REALLY guards, and the shape a naive check
 * cannot see: every probe is present, all three targets are emitted, both filenames are
 * mentioned near the top — but the `wrangler.toml` BRANCH is tested before the
 * `frontend-mode.ts` branch. A guard that compares first-mention positions passes this
 * (both variables are hoisted, mode first). A guard that reads the `[[ -f … ]]` tests
 * catches it. A frontend (which now always carries a wrangler.toml) would be classified
 * `workers` via the fallback here — never reaching the frontend-mode probe that validates
 * its declared mode, so an unknown mode would deploy silently.
 */
const REVERSED_BRANCH_SCRIPT = `
MODE_FILE="$SERVICE_PATH/src/config/frontend-mode.ts"
WRANGLER_FILE="$SERVICE_PATH/wrangler.toml"
if [[ "$SERVICE_TYPE" == "go" ]]; then
  TARGET=docker
elif [[ -f "$WRANGLER_FILE" ]]; then
  TARGET=workers
elif [[ -f "$MODE_FILE" ]]; then
  if grep -q 'modes/static' "$MODE_FILE" || grep -q 'modes/ssr-workers' "$MODE_FILE"; then
    TARGET=workers
  else
    echo "::error::Unknown frontend mode in $MODE_FILE"
    exit 1
  fi
else
  TARGET=skip
fi
echo "target=$TARGET" >> "$GITHUB_OUTPUT"
`;

// ─── Suite ────────────────────────────────────────────────────────────────────

describe('devkit CI — the release deploy routes by content, not by name', () => {
  let release: Reusable;
  let workersDeploy: Reusable;
  let workersCi: Reusable;

  beforeAll(async () => {
    release = await loadReusable('gco-release-deploy-staging.yml');
    workersDeploy = await loadReusable('gco-workers-deploy.yml');
    workersCi = await loadReusable('gco-workers-ci.yml');
  });

  it('no-op guard — the three reusables really parsed (steps + inputs found)', () => {
    expect(release.steps.length).toBeGreaterThan(5);
    expect(workersDeploy.steps.length).toBeGreaterThan(3);
    expect(workersCi.steps.length).toBeGreaterThan(5);
    expect(release.inputs.size).toBeGreaterThan(0);
  });

  // ── Bug 2 — the path predicate is gone, for good ───────────────────────────

  it('bug 2 tombstone — `startsWith(inputs.service-path` appears nowhere in the file', () => {
    expect(
      SERVICE_PATH_PREDICATE_RE.test(release.raw),
      'gco-release-deploy-staging.yml re-couples routing to a path NAME. A flat ' +
        '`frontend` (gco-iam) does not match `frontend/`, so a static site would be ' +
        'routed to deploy-workers. Detect the frontend by FILE.',
    ).toBe(false);
  });

  it('bug 2 tombstone — no `if:` routes on service type or the old frontend-mode step', () => {
    expect(staleRoutingPredicates(release)).toEqual([]);
  });

  // ── Bug 1 — one classification step, and everything downstream gates on it ──

  it('a single routing step (`id: route`) classifies the released path by content', () => {
    const route = release.steps.find((s) => s.id === 'route');
    expect(route, 'no step with `id: route`').toBeDefined();
    expect(routingScriptProblems(route!.run ?? '')).toEqual([]);
  });

  it('bug 1 tombstone — every step after routing gates on `steps.route.outputs.target`', () => {
    expect(
      ungatedStepsAfterRouting(release, 'route'),
      'an ungated step downstream of routing is exactly how a released LIBRARY ' +
        '(package.json, no wrangler.toml) reached `wrangler deploy`',
    ).toEqual([]);
  });

  it('each of the three targets owns exactly the right step', () => {
    const gateOf = (name: string): string | undefined =>
      release.steps.find((s) => s.name === name)?.if;

    expect(gateOf('Deploy the set')).toBe("steps.route.outputs.target == 'docker'");
    expect(release.steps.find((s) => s.name === 'Deploy Go service')).toBeUndefined();
    expect(gateOf('Deploy Workers service')).toBe(
      "steps.route.outputs.target == 'workers'",
    );
    // There is no `static` deploy step anymore — both static and ssr frontends deploy
    // via the single `workers` target (deploy-workers).
    expect(release.steps.find((s) => s.name === 'Deploy static Pages')).toBeUndefined();
    // A `skip` path must run ZERO steps after routing — including metadata derivation.
    expect(gateOf('Derive release metadata')).toBe("steps.route.outputs.target != 'skip'");
    // Artifact steps serve the one deployable node target — a frontend (static or ssr)
    // needs its dist/ archive before deploy-workers can publish it.
    for (const step of ['Download and verify artifact', 'Extract artifact']) {
      const gate = gateOf(step) ?? '';
      expect(gate, `${step} must run for workers`).toContain(
        "steps.route.outputs.target == 'workers'",
      );
      expect(gate, `${step} must NOT reference a retired static target`).not.toContain(
        "'static'",
      );
    }
  });

  // ── the retired Pages plumbing must not creep back ─────────────────────────

  it('the release reusable no longer declares a `pages-project-name` input', () => {
    expect(
      release.inputs.has('pages-project-name'),
      'pages-project-name was retired with the Pages deploy path — a frontend now deploys ' +
        'via deploy-workers reading its own wrangler.toml, so no project-name is passed.',
    ).toBe(false);
  });

  it('the scaffolded release caller passes no Pages project name', async () => {
    const tpl = await readFile(
      path.join(
        DEVKIT_ROOT,
        'tools/create-gco-app/templates/.github/workflows/common/release.yml.eta',
      ),
      'utf-8',
    );
    expect(tpl).not.toContain('pages-project-name');
    expect(tpl).not.toContain('CLOUDFLARE_PAGES_PROJECT_NAME');
  });

  // ── 3.5 — smoke-check ──────────────────────────────────────────────────────

  it('both deploy reusables expose `smoke-check-urls` and call the smoke-check action', () => {
    for (const wf of [release, workersDeploy]) {
      const input = wf.inputs.get('smoke-check-urls');
      expect(input, `${wf.file}: no smoke-check-urls input`).toBeDefined();
      expect(input!.required, `${wf.file}: smoke-check-urls must be optional`).toBe(false);
      expect(input!.default).toBe('');

      const smoke = wf.steps.find((s) => s.uses?.includes('/.github/actions/smoke-check@'));
      expect(smoke, `${wf.file}: no smoke-check step`).toBeDefined();
      expect(
        smoke!.if,
        `${wf.file}: the smoke step must be skipped when no URLs are supplied`,
      ).toContain("inputs.smoke-check-urls != ''");
    }
    // The release reusable must ALSO not smoke-test a path it never deployed.
    const releaseSmoke = release.steps.find((s) =>
      s.uses?.includes('/.github/actions/smoke-check@'),
    );
    expect(releaseSmoke!.if).toContain("steps.route.outputs.target != 'skip'");
  });

  it('the smoke-check composite exists in devkit and takes a `urls` input', async () => {
    const action = parseYaml(
      await readFile(
        path.join(DEVKIT_ROOT, '.github/actions/smoke-check/action.yml'),
        'utf-8',
      ),
    ) as { inputs?: Record<string, unknown>; runs?: { using?: string } };
    expect(action.runs?.using).toBe('composite');
    expect(Object.keys(action.inputs ?? {})).toContain('urls');
  });

  // ── 3.7 — concurrency ──────────────────────────────────────────────────────

  it('every deploy reusable shares ONE concurrency scheme keyed on service + environment', () => {
    // §12 is about the TARGET, not about which workflow got there first. The release path
    // (`gco-release-deploy-staging.yml`) and the manual dispatch path (`gco-workers-deploy.yml`)
    // deploy the same service to the same environment. A workflow-specific prefix
    // (`workers-deploy-…` vs `deploy-…`) puts them in DIFFERENT groups — so a release and a
    // manual dispatch of the same service run concurrently and race the same target.
    // Identical group strings are the whole mechanism; this asserts they stay identical.
    const groups = new Set<string>();

    for (const wf of [release, workersDeploy]) {
      const group = wf.concurrency?.group;
      expect(group, `${wf.file}: no concurrency group (portfolio/rules/devops/cicd.md §12)`).toBeDefined();
      expect(group).toContain('inputs.service-path');
      expect(group).toContain('inputs.environment');
      expect(
        wf.concurrency?.cancelInProgress,
        `${wf.file}: an in-progress deploy must never be cancelled`,
      ).toBe(false);
      groups.add(group!);
    }

    // The release path takes GitHub environment `stg` as well as `staging`, and keys its group on the wrangler env
    // `stg` deploys to, so a `stg` run lands in the same `…-staging` group as a manual `staging` dispatch.
    expect(release.concurrency?.group).toBe(
      "deploy-${{ inputs.service-path }}-${{ inputs.environment == 'stg' && 'staging' || inputs.environment }}",
    );
    groups.delete(release.concurrency?.group ?? '');
    expect(
      [...groups],
      'the manual deploy reusables must produce the SAME group string for the same ' +
        'service+environment as the release path, or they do not serialize against each other',
    ).toEqual(['deploy-${{ inputs.service-path }}-${{ inputs.environment }}']);
  });

  it('the website + mobile deploy reusables also declare a §12 never-cancel concurrency group', async () => {
    // §12 requires EVERY deploy reusable to serialize per service+environment. The website
    // reusables have no `environment` input (each targets a fixed environment), so their group
    // keys on `website-path` + the literal environment; mobile keys on `service-path` +
    // `environment` exactly like workers/release. All use `cancel-in-progress: false`.
    const cases: { file: string; group: string }[] = [
      {
        file: 'gco-website-deploy-staging.yml',
        group: 'deploy-${{ inputs.website-path }}-staging',
      },
      {
        file: 'gco-website-deploy-production.yml',
        group: 'deploy-${{ inputs.website-path }}-production',
      },
      {
        file: 'gco-mobile-deploy.yml',
        group: 'deploy-${{ inputs.service-path }}-${{ inputs.environment }}',
      },
    ];
    for (const { file, group } of cases) {
      const wf = await loadReusable(file);
      expect(wf.concurrency?.group, `${file}: missing §12 concurrency group`).toBe(
        group,
      );
      expect(
        wf.concurrency?.cancelInProgress,
        `${file}: an in-progress deploy must never be cancelled`,
      ).toBe(false);
    }
  });

  // ── 3.6 — the OpenAPI gate ─────────────────────────────────────────────────

  it('`gco-workers-ci.yml` gates `openapi:codegen:check` on `has-openapi` (default true)', () => {
    const input = workersCi.inputs.get('has-openapi');
    expect(input, 'no has-openapi input').toBeDefined();
    expect(input!.type).toBe('boolean');
    expect(
      input!.default,
      'the default MUST stay true — every scaffolded worker ships openapi:codegen:check, ' +
        'and a false default would silently stop running it for all of them',
    ).toBe(true);
    expect(input!.required).toBe(false);

    const generate = workersCi.steps.find((s) => s.name === 'Generate check');
    expect(generate, 'no `Generate check` step').toBeDefined();
    expect(generate!.run).toContain('openapi:codegen:check');
    expect(generate!.if).toContain('inputs.has-openapi');
  });

  it('`gco-workers-ci.yml` gates the Bundle Size Check job on `has-bundle-size` (default true)', () => {
    const input = workersCi.inputs.get('has-bundle-size');
    expect(input, 'no has-bundle-size input').toBeDefined();
    expect(input!.type).toBe('boolean');
    expect(
      input!.default,
      'the default MUST stay true — every scaffolded HTTP worker ships bundle-size:check, ' +
        'and a false default would silently stop running it for all of them',
    ).toBe(true);
    expect(input!.required).toBe(false);

    const jobs = asRecord(asRecord(parseYaml(workersCi.raw))?.['jobs']);
    const bundleSize = asRecord(jobs?.['bundle-size']);
    expect(bundleSize, 'no `bundle-size` job').toBeDefined();
    expect(str(bundleSize!['if'])).toContain('inputs.has-bundle-size');
    expect(workersCi.steps.find((s) => s.name === 'Check bundle size')?.run).toContain('bundle-size:check');
  });

  it('`gco-workers-ci.yml` runs `db:check-base` in Lint on `has-object-migrations` (default false), at depth 2', () => {
    const input = workersCi.inputs.get('has-object-migrations');
    expect(input, 'no has-object-migrations input').toBeDefined();
    expect(input!.type).toBe('boolean');
    expect(
      input!.default,
      'the default MUST stay false — only a host of Durable Object classes ships db:check-base, ' +
        'and a true default would fail every other caller on a missing script',
    ).toBe(false);
    expect(input!.required).toBe(false);

    const lint = asRecord(asRecord(asRecord(parseYaml(workersCi.raw))?.['jobs'])?.['lint']);
    const steps = (lint?.['steps'] as unknown[] | undefined)?.map((s) => asRecord(s) ?? {}) ?? [];
    const checkout = steps.find((s) => str(s['uses'])?.startsWith('actions/checkout@'));
    // The merge commit and both its parents: the base tip db:check-base compares with, and the PR head.
    expect(asRecord(checkout?.['with'])?.['fetch-depth'], 'Lint checkout depth').toBe(2);
    const check = steps.find((s) => str(s['run'])?.includes('db:check-base'));
    expect(check, 'no db:check-base step in Lint').toBeDefined();
    expect(str(check!['run'])).toBe('pnpm run db:check-base');
    expect(str(check!['if'])).toContain('inputs.has-object-migrations');
    expect(asRecord(check!['env'])).toEqual({
      GITHUB_HEAD_SHA: '${{ github.event.pull_request.head.sha }}',
      CLASS_CHANGE: "${{ contains(github.event.pull_request.labels.*.name, 'class-change') }}",
    });
  });

  // ── Negatives — every guard must reject the known-bad input ────────────────

  it('negative — the guards reject the PRE-FIX workflow (both bugs)', () => {
    const buggy = parseReusable('buggy.yml', BUGGY_WORKFLOW);

    expect(SERVICE_PATH_PREDICATE_RE.test(buggy.raw)).toBe(true);
    expect(staleRoutingPredicates(buggy).length).toBeGreaterThan(0);
    expect(buggy.steps.find((s) => s.id === 'route')).toBeUndefined();
    expect(ungatedStepsAfterRouting(buggy, 'route')).toEqual(['(no routing step at all)']);
    expect(buggy.concurrency).toBeUndefined();
    expect(buggy.inputs.has('smoke-check-urls')).toBe(false);
  });

  it('negative — the guards reject the NAIVE `wrangler.toml only, no frontend probe` fix', () => {
    // It routes frontends to `workers` (they all have a wrangler.toml now) but never
    // probes frontend-mode.ts, so it never validates the declared mode — an unknown mode
    // would deploy silently instead of ::error::-ing.
    const problems = routingScriptProblems(NAIVE_ROUTING_SCRIPT);
    expect(problems).toContain('never probes src/config/frontend-mode.ts');
    expect(problems).toContain('never greps modes/static');
    expect(problems).toContain('never greps modes/ssr-workers');
    expect(problems.some((p) => p.includes('unknown frontend mode'))).toBe(true);
  });

  it('negative — the ORDER check rejects a reversed branch even when both probes exist', () => {
    // The shape a first-mention check cannot see: both filenames are hoisted to the top
    // (mode first), every target is emitted, the ::error::s are in place — but the
    // wrangler.toml BRANCH is tested first. This is the assertion the order guard exists
    // for; if it ever stops failing here, the guard has gone vacuous.
    const problems = routingScriptProblems(REVERSED_BRANCH_SCRIPT);
    expect(
      problems.some((p) => p.includes('BRANCH is tested BEFORE')),
      `expected a branch-order violation, got: ${JSON.stringify(problems)}`,
    ).toBe(true);
    // …and it must fail for THAT reason alone — no missing probe, no missing target.
    expect(problems).not.toContain('never probes src/config/frontend-mode.ts');
    expect(problems).not.toContain('never probes wrangler.toml');
    expect(problems.some((p) => p.startsWith('never emits'))).toBe(false);

    // The order is read off the `-f` TESTS, not off the hoisted assignments: this script
    // mentions frontend-mode.ts FIRST (line 1) yet tests wrangler.toml FIRST.
    expect(REVERSED_BRANCH_SCRIPT.indexOf('frontend-mode.ts')).toBeLessThan(
      REVERSED_BRANCH_SCRIPT.indexOf('wrangler.toml'),
    );
    expect(branchOrder(REVERSED_BRANCH_SCRIPT)).toEqual(['wrangler', 'frontend-mode']);
  });

  it('the real routing script tests the frontend-mode branch before the wrangler branch', () => {
    const route = release.steps.find((s) => s.id === 'route');
    expect(branchOrder(route!.run ?? '')).toEqual(['frontend-mode', 'wrangler', 'dockerfile']);
  });

  // The routing script is shell, so it is EXECUTED against fixture trees: its own `run:` body,
  // under bash, with the env its step passes.
  async function routeOf(files: readonly string[], serviceType = 'node'): Promise<string> {
    const scratch = await mkdtemp(path.join(tmpdir(), 'devkit-deploy-route-'));
    try {
      const servicePath = 'server/pkg';
      for (const file of files) {
        const full = path.join(scratch, servicePath, file);
        await mkdir(path.dirname(full), { recursive: true });
        await writeFile(full, file.endsWith('frontend-mode.ts') ? "import 'modes/static';\n" : '');
      }
      const script = path.join(scratch, 'route.sh');
      const output = path.join(scratch, 'output');
      await writeFile(script, release.steps.find((s) => s.id === 'route')?.run ?? '');
      await writeFile(output, '');
      const result = spawnSync('bash', ['--noprofile', '--norc', '-e', script], {
        encoding: 'utf8',
        cwd: scratch,
        env: {
          PATH: process.env['PATH'] ?? '',
          GITHUB_OUTPUT: output,
          SERVICE_PATH: servicePath,
          SERVICE_TYPE: serviceType,
        },
      });
      expect(result.status, result.stderr).toBe(0);
      return /^target=(.*)$/m.exec(await readFile(output, 'utf8'))?.[1] ?? '(none)';
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  }

  it('a server/postgres/<db> package (package.json and Dockerfile, no go.mod) routes to docker', async () => {
    expect(await routeOf(['package.json', 'Dockerfile', 'migrations/0001_init.sql'])).toBe('docker');
  });

  it('a Go service routes to docker, and a frontend or a worker with a Dockerfile stays workers', async () => {
    expect(await routeOf(['go.mod', 'Dockerfile'], 'go')).toBe('docker');
    expect(await routeOf(['package.json', 'src/config/frontend-mode.ts', 'wrangler.toml', 'Dockerfile'])).toBe(
      'workers',
    );
    expect(await routeOf(['package.json', 'wrangler.toml', 'Dockerfile'])).toBe('workers');
    expect(await routeOf(['package.json'])).toBe('skip');
  });

  it('negative — the order check rejects a Dockerfile branch tested before wrangler.toml', () => {
    const script = [
      'if [[ -f "$SERVICE_PATH/src/config/frontend-mode.ts" ]]; then TARGET=workers',
      'elif [[ -f "$SERVICE_PATH/Dockerfile" ]]; then TARGET=docker',
      'elif [[ -f "$SERVICE_PATH/wrangler.toml" ]]; then TARGET=workers',
      'else TARGET=skip; fi',
    ].join('\n');
    expect(routingScriptProblems(script).some((p) => p.includes('Dockerfile BRANCH'))).toBe(true);
  });

  it('negative — an ungated deploy step is caught even when routing exists', () => {
    const halfFixed = parseReusable(
      'half-fixed.yml',
      `
jobs:
  deploy:
    steps:
      - name: Detect deploy target
        id: route
        run: echo "target=workers" >> "$GITHUB_OUTPUT"
      - name: Deploy Workers service
        if: steps.type.outputs.type == 'node'
        uses: x@v1
`,
    );
    expect(ungatedStepsAfterRouting(halfFixed, 'route')).toEqual([
      "Deploy Workers service: if=steps.type.outputs.type == 'node'",
    ]);
    expect(staleRoutingPredicates(halfFixed).length).toBeGreaterThan(0);
  });
});

// ─── The OTA lane: i18n catalogs and the build mode (gco-portfolio#158) ────────
//
// WHAT IS GUARDED. `eas update` exports the JS bundle ON THE RUNNER. An app with the i18n
// machinery keeps its compiled catalogs out of git (`gco-i18n sync`, the app's `i18n:sync`
// script, writes them), so an export with no sync before it has no catalog to bundle. And
// `eas.json`'s per-profile `env` reaches `eas build` only: with `EXPO_PUBLIC_APP_ENV` unset
// the export is a development-mode bundle, pseudo-locales included, whatever channel it is
// published to. The mode therefore follows the `environment` input the way the store lane's
// profiles do, and a value that names no mode stops the job before the publish.
//
// The mapping is shell, so it is EXECUTED: the step's own `run:` body, taken from the YAML,
// under bash with `-eo pipefail`. The lane runs it under `bash -e`; the script holds no
// pipeline, so the two agree for it.

interface JobStep {
  name?: string;
  uses?: string;
  run?: string;
  env?: Record<string, string>;
  with?: Record<string, unknown>;
  'working-directory'?: string;
}

interface DeployJob {
  env?: Record<string, string>;
  defaults?: { run?: { 'working-directory'?: string } };
  steps?: JobStep[];
}

const MOBILE_DEPLOY = path.join(DEVKIT_ROOT, '.github/workflows/gco-mobile-deploy.yml');
const EAS_JSON = path.join(
  DEVKIT_ROOT,
  'tools/create-gco-app/templates/components/mobile/eas.json',
);
const OTA_SYNC_STEP = 'Sync i18n catalogs';
const OTA_MODE_STEP = 'Resolve the build mode';
const OTA_REFUSAL =
  '::error::environment must be staging or production to publish an OTA update. No build ' +
  'mode was set and nothing was published.';

/**
 * Everything in the job, other than the mode step, that sets or names
 * `EXPO_PUBLIC_APP_ENV`: `job env` for the job's own `env:`, a step's name otherwise. The
 * rule is one source, the mode step. Read in actions/runner at `5f0b3ddc`, not run: a
 * literal on the job is a second source that the mode step's `GITHUB_ENV` write replaces,
 * so it would become the value only if the mode step were removed or failed to write; a
 * literal on the publish step is the one that shadows the mapping.
 */
function otherModeSources(job: DeployJob): string[] {
  const sources = Object.keys(job.env ?? {}).includes('EXPO_PUBLIC_APP_ENV') ? ['job env'] : [];
  for (const step of job.steps ?? []) {
    if (step.name === OTA_MODE_STEP) continue;
    if (
      Object.keys(step.env ?? {}).includes('EXPO_PUBLIC_APP_ENV') ||
      (step.run ?? '').includes('EXPO_PUBLIC_APP_ENV')
    ) {
      sources.push(step.name ?? '(unnamed step)');
    }
  }
  return sources;
}

/**
 * True when a store-release build script picks its profile the way the OTA mapping
 * assumes: `production` builds the `production` profile, anything else the `preview` one.
 */
function storePicksProfileAsMapped(script: string): boolean {
  return /if \[ "\$ENVIRONMENT" = "production" \]; then\s+eas build [^\n]*--profile production[^\n]*\s+else\s+eas build [^\n]*--profile preview/.test(
    script,
  );
}

// ─── Negatives: what each of the two guards above must refuse ─────────────────

const MODE_STEP_ONLY: JobStep = {
  name: OTA_MODE_STEP,
  env: { ENVIRONMENT: '${{ inputs.environment }}' },
  run: 'echo "EXPO_PUBLIC_APP_ENV=$mode" >> "$GITHUB_ENV"',
};
const PUBLISH_STEP: JobStep = {
  name: 'Publish OTA update',
  run: 'eas update --channel "$ENVIRONMENT" --message "$SHA" --non-interactive',
};

/**
 * A literal on the job, the way the Android E2E job sets it: a second source. The mode
 * step's write still replaces it (see `otherModeSources`), so a staging update stays
 * `staging`; the literal is what the publish would get were the mode step ever removed.
 */
const JOB_LEVEL_MODE: DeployJob = {
  env: { EXPO_PUBLIC_APP_ENV: 'production' },
  steps: [MODE_STEP_ONLY, PUBLISH_STEP],
};

/** The mode as a literal on the publish step: it shadows what the mode step exported. */
const PUBLISH_STEP_MODE: DeployJob = {
  steps: [MODE_STEP_ONLY, { ...PUBLISH_STEP, env: { EXPO_PUBLIC_APP_ENV: 'production' } }],
};

/** The store-release script with its branches swapped: production would build `preview`. */
const SWAPPED_STORE_SCRIPT = [
  'if [ "$ENVIRONMENT" = "production" ]; then',
  '  eas build --platform all --profile preview --non-interactive',
  'else',
  '  eas build --platform all --profile production --non-interactive --auto-submit',
  'fi',
  '',
].join('\n');

describe('gco-mobile-deploy — the OTA lane syncs the catalogs and sets the build mode', () => {
  let ota: DeployJob;
  let store: DeployJob;
  let profiles: Record<string, { env?: Record<string, string> }>;
  let scratch: string;
  let runCount = 0;

  beforeAll(async () => {
    const parsed = parseYaml(await readFile(MOBILE_DEPLOY, 'utf8')) as {
      jobs?: Record<string, DeployJob>;
    };
    const otaJob = parsed.jobs?.['ota-update'];
    const storeJob = parsed.jobs?.['store-release'];
    if (otaJob?.steps === undefined || storeJob?.steps === undefined) {
      throw new Error('gco-mobile-deploy.yml: no ota-update or store-release job with steps');
    }
    ota = otaJob;
    store = storeJob;
    profiles = (
      JSON.parse(await readFile(EAS_JSON, 'utf8')) as {
        build: Record<string, { env?: Record<string, string> }>;
      }
    ).build;
    scratch = await mkdtemp(path.join(tmpdir(), 'devkit-mobile-deploy-mode-'));
  });

  afterAll(async () => {
    await rm(scratch, { recursive: true, force: true });
  });

  const otaSteps = (): JobStep[] => ota.steps ?? [];
  const at = (predicate: (step: JobStep) => boolean): number => otaSteps().findIndex(predicate);
  const publishAt = (): number => at((step) => /\beas update\b/.test(step.run ?? ''));
  const errorLines = (stdout: string): string[] =>
    stdout.split('\n').filter((line) => line.startsWith('::error::'));

  function otaStep(name: string): JobStep {
    const step = otaSteps().find((candidate) => candidate.name === name);
    if (step?.run === undefined) {
      throw new Error(`no step named "${name}" with a run: body in the ota-update job`);
    }
    return step;
  }

  /** Run the mode step's own script, with `environment` set to `value`. */
  async function resolveMode(
    value: string,
  ): Promise<{ status: number | null; stdout: string; githubEnv: string }> {
    runCount += 1;
    const script = path.join(scratch, `run-${runCount}.sh`);
    const githubEnv = path.join(scratch, `run-${runCount}.env`);
    await writeFile(script, otaStep(OTA_MODE_STEP).run ?? '');
    await writeFile(githubEnv, '');
    const result = spawnSync('bash', ['--noprofile', '--norc', '-eo', 'pipefail', script], {
      encoding: 'utf8',
      cwd: scratch,
      env: { PATH: process.env['PATH'] ?? '', GITHUB_ENV: githubEnv, ENVIRONMENT: value },
    });
    return {
      status: result.status,
      stdout: result.stdout,
      githubEnv: await readFile(githubEnv, 'utf8'),
    };
  }

  it("runs the app's own i18n:sync script, when it has one, after the install and before the publish", () => {
    const syncAt = at((step) => step.name === OTA_SYNC_STEP);
    const installAt = at((step) => (step.run ?? '').includes('pnpm install'));

    expect(syncAt, `no "${OTA_SYNC_STEP}" step in the ota-update job`).toBeGreaterThanOrEqual(0);
    expect((otaStep(OTA_SYNC_STEP).run ?? '').trim()).toBe('pnpm run --if-present i18n:sync');
    // The job's default working directory is the app; the step must not leave it.
    expect(ota.defaults?.run?.['working-directory']).toBe('${{ inputs.service-path }}');
    expect(otaStep(OTA_SYNC_STEP)['working-directory']).toBeUndefined();

    expect(installAt, 'no install step found').toBeGreaterThanOrEqual(0);
    expect(publishAt(), 'no `eas update` step found').toBeGreaterThanOrEqual(0);
    expect(syncAt).toBeGreaterThan(installAt);
    expect(syncAt, '`eas update` exports the bundle: the catalogs must exist first').toBeLessThan(
      publishAt(),
    );
  });

  it('resolves the mode before the publish, from the input through env alone', () => {
    const modeAt = at((step) => step.name === OTA_MODE_STEP);
    expect(modeAt, `no "${OTA_MODE_STEP}" step in the ota-update job`).toBeGreaterThanOrEqual(0);
    expect(modeAt).toBeLessThan(publishAt());
    expect(otaStep(OTA_MODE_STEP).env?.['ENVIRONMENT']).toBe('${{ inputs.environment }}');
    expect(otaStep(OTA_MODE_STEP).run).not.toContain('${{');
  });

  it('leaves the mode step as the only source of EXPO_PUBLIC_APP_ENV in the job', () => {
    expect(otherModeSources(ota)).toEqual([]);
  });

  it('NEGATIVE: a mode set on the job, or on the publish step, is named as a second source', () => {
    expect(otherModeSources(JOB_LEVEL_MODE)).toEqual(['job env']);
    expect(otherModeSources(PUBLISH_STEP_MODE)).toEqual(['Publish OTA update']);
  });

  it.each([
    ['staging', 'preview'],
    ['production', 'production'],
  ])(
    "environment %s — exports the mode the store lane's %s profile builds with",
    async (environment, profile) => {
      const expected = profiles[profile]?.env?.['EXPO_PUBLIC_APP_ENV'];
      expect(
        expected,
        `eas.json: the ${profile} profile sets no EXPO_PUBLIC_APP_ENV`,
      ).toBeDefined();

      const run = await resolveMode(environment);
      expect(run.status).toBe(0);
      expect(run.githubEnv).toBe(`EXPO_PUBLIC_APP_ENV=${expected}\n`);
      expect(errorLines(run.stdout)).toEqual([]);
    },
  );

  it('the store lane still picks its profile the way the mapping assumes', () => {
    // The mapping mirrors this script: production builds the `production` profile, anything
    // else the `preview` one. If the store lane changes, the mapping is re-read with it.
    const build = (store.steps ?? []).find((step) => /\beas build\b/.test(step.run ?? ''))?.run;
    expect(build, 'no `eas build` step in the store-release job').toBeDefined();
    expect(storePicksProfileAsMapped(build ?? '')).toBe(true);
  });

  it('NEGATIVE: a store script with the branches swapped is refused', () => {
    expect(storePicksProfileAsMapped(SWAPPED_STORE_SCRIPT)).toBe(false);
  });

  it.each([
    ['empty', ''],
    ['the profile name, not the environment', 'preview'],
    ['development', 'development'],
    ['another case', 'Production'],
    ['an abbreviation', 'prod'],
    ['trailing space', 'production '],
    ['trailing newline', 'production\n'],
    ['a second line', 'staging\nEXPO_PUBLIC_APP_ENV=development'],
    ['a glob', '*'],
  ])('environment %s — refused, and nothing reaches GITHUB_ENV', async (_row, value) => {
    const run = await resolveMode(value);
    expect(run.status).toBe(1);
    expect(run.githubEnv).toBe('');
    expect(errorLines(run.stdout)).toEqual([OTA_REFUSAL]);
  });
});

// ─── gco-mobile-deploy: how both lanes install eas-cli (gco-devkit#963) ───────
//
// `expo/expo-github-action@v9` installs eas-cli by running `<packager> add eas-cli@<version>`
// in an empty directory of its own (`src/packager.ts` at v9). With `packager: pnpm`, pnpm 11
// exits 1 on eas-cli's unapproved build scripts (`ERR_PNPM_IGNORED_BUILDS`: dtrace-provider,
// protobufjs), so nightale's Mobile - Deploy run 38937926576 stopped before `eas build`.
// npm differs by major (measured, gco-devkit#963): npm 11.17.0, the runner's under node
// 26.5.0, RUNS both scripts and exits 0; npm 12 skips them with a warning and exits 0. The
// step holds `EXPO_TOKEN`, so it also sets `npm_config_ignore_scripts: 'true'`: no
// dependency script runs there on either major, and eas-cli works without them. The
// install is a throwaway tool directory, not the app's tree, so the app's own pnpm policy is
// untouched. Every EAS setup step is held to both: an unset `packager` falls back to the
// action's default, `yarn`, which is not the choice either. It is also held to an exact
// `eas-version` (portfolio/rules/devops/cicd.md §5): `latest`, or no version, installs whatever
// npm resolves on the day, in a step that holds `EXPO_TOKEN`.

const EAS_SETUP_ACTION = 'expo/expo-github-action@';
const EAS_LANES = ['store-release', 'ota-update'] as const;

/**
 * One finding per EAS setup step in `job` not on `npm`, one per step that lets install scripts
 * run, one per step whose eas-cli is not an exact version, or one when the job has none.
 */
function easInstallFindings(jobName: string, job: DeployJob): string[] {
  const setups = (job.steps ?? []).filter((step) =>
    (step.uses ?? '').startsWith(EAS_SETUP_ACTION),
  );
  if (setups.length === 0) return [`${jobName}: no ${EAS_SETUP_ACTION} step`];
  return setups.flatMap((step) => {
    const label = `${jobName}: "${step.name ?? '(unnamed step)'}"`;
    const findings: string[] = [];
    const packager = step.with?.['packager'];
    if (packager !== 'npm') {
      const named = typeof packager === 'string' ? packager : 'the default (yarn)';
      findings.push(`${label} installs eas-cli with ${named}`);
    }
    if (step.env?.['npm_config_ignore_scripts'] !== 'true') {
      findings.push(`${label} lets eas-cli's install scripts run`);
    }
    const version = step.with?.['eas-version'];
    if (typeof version !== 'string' || !/^\d+\.\d+\.\d+$/.test(version)) {
      findings.push(`${label} installs eas-cli at ${JSON.stringify(version)}, not an exact version`);
    }
    return findings;
  });
}

const IGNORE_SCRIPTS = { npm_config_ignore_scripts: 'true' };

/** The #963 pre-fix setup, at an exact eas-cli so its cells isolate the packager and scripts. */
const PRE_FIX_SETUP: JobStep = {
  name: 'Setup EAS',
  uses: 'expo/expo-github-action@v9',
  with: { 'eas-version': '24.12.1', token: '${{ secrets.EXPO_TOKEN }}', packager: 'pnpm' },
};

describe('gco-mobile-deploy — both lanes install an exact eas-cli with npm, no scripts (#963)', () => {
  let jobs: Record<string, DeployJob>;

  beforeAll(async () => {
    const parsed = parseYaml(await readFile(MOBILE_DEPLOY, 'utf8')) as {
      jobs?: Record<string, DeployJob>;
    };
    jobs = parsed.jobs ?? {};
  });

  it.each(EAS_LANES)('%s — each EAS setup step uses npm with scripts off, at an exact version', (lane) => {
    const job = jobs[lane];
    expect(job, `gco-mobile-deploy.yml: no ${lane} job`).toBeDefined();
    expect(easInstallFindings(lane, job ?? {})).toEqual([]);
  });

  it('no other job in the reusable sets up EAS', () => {
    const others = Object.entries(jobs)
      .filter(([name]) => !(EAS_LANES as readonly string[]).includes(name))
      .filter(([, job]) =>
        (job.steps ?? []).some((step) => (step.uses ?? '').startsWith(EAS_SETUP_ACTION)),
      )
      .map(([name]) => name);
    expect(others).toEqual([]);
  });

  it('NEGATIVE: the pre-fix pnpm setup, an unset packager, scripts left on, a floating version, no setup', () => {
    expect(easInstallFindings('store-release', { steps: [PRE_FIX_SETUP] })).toEqual([
      'store-release: "Setup EAS" installs eas-cli with pnpm',
      'store-release: "Setup EAS" lets eas-cli\'s install scripts run',
    ]);
    const unset: JobStep = {
      ...PRE_FIX_SETUP,
      env: IGNORE_SCRIPTS,
      with: { 'eas-version': '24.12.1', token: '${{ secrets.EXPO_TOKEN }}' },
    };
    expect(easInstallFindings('ota-update', { steps: [unset] })).toEqual([
      'ota-update: "Setup EAS" installs eas-cli with the default (yarn)',
    ]);
    const npmWithScripts: JobStep = {
      ...PRE_FIX_SETUP,
      with: { ...PRE_FIX_SETUP.with, packager: 'npm' },
    };
    expect(easInstallFindings('store-release', { steps: [npmWithScripts] })).toEqual([
      'store-release: "Setup EAS" lets eas-cli\'s install scripts run',
    ]);
    expect(
      easInstallFindings('store-release', { steps: [{ ...npmWithScripts, env: IGNORE_SCRIPTS }] }),
    ).toEqual([]);
    const fixed: JobStep = { ...PRE_FIX_SETUP, env: IGNORE_SCRIPTS, with: { ...PRE_FIX_SETUP.with, packager: 'npm' } };
    expect(easInstallFindings('store-release', { steps: [fixed] })).toEqual([]);
    expect(
      easInstallFindings('store-release', {
        steps: [{ ...fixed, with: { ...fixed.with, 'eas-version': 'latest' } }],
      }),
    ).toEqual(['store-release: "Setup EAS" installs eas-cli at "latest", not an exact version']);
    expect(
      easInstallFindings('ota-update', {
        steps: [{ ...fixed, with: { ...fixed.with, 'eas-version': '^24.12.1' } }],
      }),
    ).toEqual(['ota-update: "Setup EAS" installs eas-cli at "^24.12.1", not an exact version']);
    expect(
      easInstallFindings('ota-update', {
        steps: [{ ...fixed, with: { token: '${{ secrets.EXPO_TOKEN }}', packager: 'npm' } }],
      }),
    ).toEqual(['ota-update: "Setup EAS" installs eas-cli at undefined, not an exact version']);
    expect(easInstallFindings('ota-update', { steps: [PUBLISH_STEP] })).toEqual([
      'ota-update: no expo/expo-github-action@ step',
    ]);
  });
});

// ─── The Sentry release step reads history (gco-devkit#994) ──────────────────
//
// `getsentry/action-release@v3` defaults to `set_commits: auto`: sentry-cli asks Sentry for the
// previous release's last commit, then walks back from HEAD until it meets it
// (`get_commits_from_git`, `src/utils/vcs.rs` at sentry-cli 2.58.6, the version the v3 image
// bundles). Behind `actions/checkout`'s default `fetch-depth: 1` that walk ends at HEAD, so every
// release after an app's first one fails: nightale's Mobile - Deploy run 39040539519 at 1.4.3,
// "Could not find the SHA of the previous release in the git history". The action's README asks
// for `fetch-depth: 0`. With full history the walk still misses when the previous release's
// commit is not an ancestor of HEAD (a version deployed after a newer one, a rewritten tag), and
// `ignore_missing` is the action's documented input for that case: the release is created with
// the default commit count instead of failing a deploy whose builds already finished.

const SENTRY_RELEASE_ACTION = 'getsentry/action-release@';
const CHECKOUT_ACTION = 'actions/checkout@';
const WORKFLOWS_DIR = path.join(DEVKIT_ROOT, '.github/workflows');

/** A scalar `with:` value as the action receives it, a string; anything else is not one. */
function asInput(value: unknown): string | undefined {
  return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean'
    ? String(value)
    : undefined;
}

/**
 * One finding per Sentry release step in `job` that sets commits from local history (`set_commits`
 * unset or `auto`) and whose nearest earlier checkout is missing or shallow, and one per such step
 * that lets a missing previous commit fail it. `skip` reads no history, and `manual` takes its
 * commits as inputs. GitHub passes every `with:` value to the action as a string, so `0` and
 * `'0'`, `true` and `'true'` are the same input.
 */
function sentryHistoryFindings(jobName: string, job: DeployJob): string[] {
  const steps = job.steps ?? [];
  return steps.flatMap((step, index) => {
    if (!(step.uses ?? '').startsWith(SENTRY_RELEASE_ACTION)) return [];
    const setCommits = step.with?.['set_commits'];
    if (setCommits !== undefined && asInput(setCommits) !== 'auto') return [];
    const label = `${jobName}: "${step.name ?? '(unnamed step)'}"`;
    const findings: string[] = [];
    const checkout = steps
      .slice(0, index)
      .reverse()
      .find((earlier) => (earlier.uses ?? '').startsWith(CHECKOUT_ACTION));
    if (checkout === undefined) {
      findings.push(`${label} has no checkout before it`);
    } else if (asInput(checkout.with?.['fetch-depth']) !== '0') {
      const depth = checkout.with?.['fetch-depth'];
      const named = depth === undefined ? 'the default depth (1)' : `fetch-depth ${JSON.stringify(depth)}`;
      findings.push(`${label} reads a checkout at ${named}`);
    }
    if (asInput(step.with?.['ignore_missing']) !== 'true') {
      findings.push(`${label} fails when the previous release's commit is not in history`);
    }
    return findings;
  });
}

const PRE_FIX_SENTRY_JOB: DeployJob = {
  steps: [
    { name: 'Checkout', uses: 'actions/checkout@v7' },
    {
      name: 'Create Sentry release',
      uses: 'getsentry/action-release@v3',
      with: { version: '${{ steps.sentry.outputs.release }}', finalize: true },
    },
  ],
};

describe('gco-mobile-deploy — the Sentry release step sees full history (#994)', () => {
  it('store-release: the Sentry step follows a full-history checkout and tolerates a lost commit', async () => {
    const parsed = parseYaml(await readFile(MOBILE_DEPLOY, 'utf8')) as {
      jobs?: Record<string, DeployJob>;
    };
    const job = parsed.jobs?.['store-release'];
    expect(job, 'gco-mobile-deploy.yml: no store-release job').toBeDefined();
    const sentrySteps = (job?.steps ?? []).filter((step) =>
      (step.uses ?? '').startsWith(SENTRY_RELEASE_ACTION),
    );
    expect(sentrySteps.map((step) => step.name)).toEqual(['Create Sentry release']);
    expect(sentryHistoryFindings('store-release', job ?? {})).toEqual([]);
  });

  it('every workflow in .github/workflows holds each Sentry release step to the same', async () => {
    const files = (await readdir(WORKFLOWS_DIR)).filter((file) => /\.ya?ml$/.test(file)).sort();
    expect(files).toContain('gco-mobile-deploy.yml');
    const findings: string[] = [];
    for (const file of files) {
      const parsed = parseYaml(await readFile(path.join(WORKFLOWS_DIR, file), 'utf8')) as {
        jobs?: Record<string, DeployJob>;
      };
      for (const [jobName, job] of Object.entries(parsed.jobs ?? {})) {
        findings.push(...sentryHistoryFindings(`${file} ${jobName}`, job));
      }
    }
    expect(findings).toEqual([]);
  });

  it('NEGATIVE: the pre-fix job, an explicit depth of 1, no checkout, and the fixed shape', () => {
    expect(sentryHistoryFindings('store-release', PRE_FIX_SENTRY_JOB)).toEqual([
      'store-release: "Create Sentry release" reads a checkout at the default depth (1)',
      'store-release: "Create Sentry release" fails when the previous release\'s commit is not in history',
    ]);
    const [checkout, sentry] = PRE_FIX_SENTRY_JOB.steps ?? [];
    const tolerant: JobStep = { ...sentry, with: { ...sentry?.with, ignore_missing: true } };
    expect(
      sentryHistoryFindings('store-release', {
        steps: [{ ...checkout, with: { 'fetch-depth': 1 } }, tolerant],
      }),
    ).toEqual(['store-release: "Create Sentry release" reads a checkout at fetch-depth 1']);
    expect(sentryHistoryFindings('store-release', { steps: [tolerant] })).toEqual([
      'store-release: "Create Sentry release" has no checkout before it',
    ]);
    expect(
      sentryHistoryFindings('store-release', {
        steps: [{ ...checkout, with: { 'fetch-depth': 0 } }, tolerant],
      }),
    ).toEqual([]);
  });

  it('the action reads every input as a string, and only `auto` reads local history', () => {
    const [checkout, sentry] = PRE_FIX_SENTRY_JOB.steps ?? [];
    const quoted: DeployJob = {
      steps: [
        { ...checkout, with: { 'fetch-depth': '0' } },
        { ...sentry, with: { ...sentry?.with, ignore_missing: 'true' } },
      ],
    };
    expect(sentryHistoryFindings('store-release', quoted)).toEqual([]);
    const explicitAuto: DeployJob = {
      steps: [checkout ?? {}, { ...sentry, with: { ...sentry?.with, set_commits: 'auto' } }],
    };
    expect(sentryHistoryFindings('store-release', explicitAuto)).toEqual([
      'store-release: "Create Sentry release" reads a checkout at the default depth (1)',
      'store-release: "Create Sentry release" fails when the previous release\'s commit is not in history',
    ]);
    for (const mode of ['skip', 'manual']) {
      const job: DeployJob = {
        steps: [checkout ?? {}, { ...sentry, with: { ...sentry?.with, set_commits: mode } }],
      };
      expect(sentryHistoryFindings('store-release', job)).toEqual([]);
    }
  });
});
