/**
 * UNIT — devkit's `Build & Test` runs every shard of ci-test-shards.json, and fails
 * when setup or any shard fails (gco-devkit#1149).
 *
 * The root `ci-test-shards.mjs check` holds the map to the workspace: each package with
 * a test script is in exactly one shard. This file holds the workflow to the map: the
 * `test` job's matrix is exactly the map's shard keys, with no `include` or `exclude`, the
 * shard step runs the pinned command that selects its packages from the map, and the `ci`
 * job, the one named `Build & Test`, needs `setup`, `test`, `acceptance-parity`, the acceptance planner, `acceptance`,
 * `acceptance-hosted` and `acceptance-ledger`, runs whatever they returned and fails unless each
 * succeeded or was skipped where the Design allows it. The test shards, the two acceptance jobs and the ledger job are
 * HEAVY (galanov-and-co/gco-portfolio#236): each runs only under the standard heavy gate (`HEAVY`), and the gate allows
 * their skip where that gate is `false`, the test shards except on create-gco-app's release PR, which runs the cli.e2e
 * shard alone off the gate. Under the gate the two acceptance jobs and the ledger job may also skip on a draft or with
 * the planner's flags false, and `acceptance-parity` with the planner's `parity` false alone. A draft under the gate
 * whose planner selected acceptance fails, naming `gh pr ready`, so its green draft check never stands in for the
 * acceptance run. The ledger job checks the
 * union of the run's lane ledgers and records the run's coverage under its tree. `devkit-acceptance-nightly.yml` runs
 * on one cron and on dispatch, its planner running nothing on a schedule unless the repository is public, with a planner of its own and `devkit-ci.yml`'s test job and three suite jobs
 * step for step, each without the pull-request and heavy-gate part of its condition, the test job with every shard,
 * the test and hosted ones needing its planner alone. `acceptance-parity` is a matrix from the planner: the `checks` entry runs
 * the guards, every entry with files runs its packed `structure-*` files, and each step is pinned to its flag. The gate
 * script is pinned as text and also run under bash for each combination. No `defaults` reach the pinned steps. A
 * shard key missing from the matrix would drop its packages' tests without a red anywhere.
 *
 * A `<dir>:<file>` entry runs one file in a shard of its own. Whether the other shards holding its `dir` leave the
 * file out is decided by where vitest applies `GCO_VITEST_FILE` and `GCO_VITEST_EXCLUDE`, so it is held by behaviour,
 * not by text: the `dir`'s own test script runs as `vitest list --filesOnly` under each shard's variables, as the
 * "Run tests" step's calls print them, and the lists must divide the package's files with the file in exactly one.
 *
 * Leaf imports only: importing the acceptance harness barrel installs process signal
 * handlers and would turn this fast PR gate into an acceptance run.
 */

import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';

import { ALL_CAPABILITIES, ALLOW_SKIPS_ENV, CAPABILITIES_ENV } from '../harness/capabilities.js';
import { parseYamlDocument, workflowFiles } from '../harness/continue-on-error.js';
import { DEVKIT_ROOT } from '../harness/devkit-root.js';

const CI = '.github/workflows/devkit-ci.yml';
/**
 * The standard heavy gate (galanov-and-co/gco-portfolio#236), the exact condition every heavy job carries: a dispatch, a
 * public repository (whose minutes are free), or the org kill switch GCO_HEAVY_CI. On a private copy's pull request it is
 * false.
 */
const HEAVY =
  "github.event_name == 'workflow_dispatch' || github.event.repository.visibility == 'public' || vars.GCO_HEAVY_CI == 'true'";
/** create-gco-app's release PR, whose cli.e2e shard and canary release-gate.mjs reads, so it runs them off the gate. */
const RELEASE_BRANCH = 'release-please--branches--main--components--create-gco-app';
const MAP = 'ci-test-shards.json';
const GATE_STEP = 'Require every job to succeed or to be skipped where allowed';
/**
 * The gate step's `env`, pinned whole: each result read from `needs`, the planner's flags, the heavy gate, the head
 * branch and the draft state that decide whether a skipped heavy job is allowed, and the pull request's number for
 * `gh pr ready`.
 */
const GATE_ENV: Readonly<Record<string, string>> = {
  HEAVY: `\${{ ${HEAVY} }}`,
  HEAD_REF: '${{ github.head_ref }}',
  DRAFT: '${{ github.event.pull_request.draft }}',
  PR_NUMBER: '${{ github.event.pull_request.number }}',
  SETUP_RESULT: '${{ needs.setup.result }}',
  TEST_RESULT: '${{ needs.test.result }}',
  HEADLESS_RESULT: '${{ needs.headless-components.result }}',
  UI_CHECKS_RESULT: '${{ needs.ui-checks.result }}',
  PARITY_RESULT: '${{ needs.acceptance-parity.result }}',
  PLANNER_RESULT: '${{ needs.planner.result }}',
  RUN: '${{ needs.planner.outputs.run }}',
  VISUAL: '${{ needs.planner.outputs.visual }}',
  HERMES: '${{ needs.planner.outputs.hermes }}',
  PARITY: '${{ needs.planner.outputs.parity }}',
  ACCEPTANCE_RESULT: '${{ needs.acceptance.result }}',
  HOSTED_RESULT: '${{ needs.acceptance-hosted.result }}',
  LEDGER_RESULT: '${{ needs.acceptance-ledger.result }}',
};
/** The jobs `Build & Test` needs. */
const GATE_NEEDS = [
  'setup',
  'test',
  'headless-components',
  'ui-checks',
  'acceptance-parity',
  'planner',
  'acceptance',
  'acceptance-hosted',
  'acceptance-ledger',
];
/**
 * The gate's `run`, pinned whole: any edit to it, such as an early `exit 0` or `= failure`, is a contract change.
 * The pin is also run under bash for each combination of results and flags ("the gate script decides"), so what it
 * allows is held by behaviour as well as by text.
 */
const GATE_RUN = [
  'echo "heavy: ${HEAVY}; head: ${HEAD_REF}; draft: ${DRAFT}; run: ${RUN}; visual: ${VISUAL}; hermes: ${HERMES}; parity: ${PARITY}"',
  'echo "setup: ${SETUP_RESULT}; test shards: ${TEST_RESULT}; headless components: ${HEADLESS_RESULT}; UI checks: ${UI_CHECKS_RESULT}; acceptance parity: ${PARITY_RESULT}; planner: ${PLANNER_RESULT}; acceptance: ${ACCEPTANCE_RESULT}; acceptance-hosted: ${HOSTED_RESULT}; acceptance ledger: ${LEDGER_RESULT}"',
  'problems=()',
  '[ "$SETUP_RESULT" = success ] || problems+=("setup is ${SETUP_RESULT}")',
  'case "$TEST_RESULT" in',
  '  success) ;;',
  `  skipped) { [ "$HEAVY" = false ] && [ "$HEAD_REF" != ${RELEASE_BRANCH} ]; } || problems+=("the test shards are skipped with heavy=\${HEAVY} on \${HEAD_REF}") ;;`,
  '  *) problems+=("the test shards are ${TEST_RESULT}") ;;',
  'esac',
  'case "$HEADLESS_RESULT" in',
  '  success) ;;',
  `  skipped) [ "$HEAVY" = false ] || problems+=("the headless components' tests are skipped with heavy=\${HEAVY}") ;;`,
  `  *) problems+=("the headless components' tests are \${HEADLESS_RESULT}") ;;`,
  'esac',
  'case "$UI_CHECKS_RESULT" in',
  '  success) ;;',
  `  skipped) [ "$HEAVY" = false ] || problems+=("the UI checks' tests are skipped with heavy=\${HEAVY}") ;;`,
  `  *) problems+=("the UI checks' tests are \${UI_CHECKS_RESULT}") ;;`,
  'esac',
  '[ "$PLANNER_RESULT" = success ] || problems+=("the planner is ${PLANNER_RESULT}")',
  'case "$PARITY_RESULT" in',
  '  success) ;;',
  '  skipped) [ "$PARITY" = false ] || problems+=("acceptance parity is skipped with parity=${PARITY}") ;;',
  '  *) problems+=("acceptance parity is ${PARITY_RESULT}") ;;',
  'esac',
  'exempt=false',
  'if [ "$HEAVY" = false ] || [ "$DRAFT" = true ]; then exempt=true; fi',
  'if [ "$HEAVY" != false ] && [ "$DRAFT" = true ] && { [ "$RUN" = true ] || [ "$VISUAL" = true ] || [ "$HERMES" = true ]; }; then problems+=("a draft runs no acceptance; when it is ready to merge: gh pr ready ${PR_NUMBER} --repo ${GITHUB_REPOSITORY}"); fi',
  'case "$ACCEPTANCE_RESULT" in',
  '  success) ;;',
  '  skipped) [ "$exempt" = true ] || [ "$RUN" = false ] || problems+=("acceptance is skipped with run=${RUN}") ;;',
  '  *) problems+=("acceptance is ${ACCEPTANCE_RESULT}") ;;',
  'esac',
  'case "$HOSTED_RESULT" in',
  '  success) ;;',
  '  skipped) [ "$exempt" = true ] || { [ "$VISUAL" = false ] && [ "$HERMES" = false ]; } || problems+=("acceptance-hosted is skipped with visual=${VISUAL}, hermes=${HERMES}") ;;',
  '  *) problems+=("acceptance-hosted is ${HOSTED_RESULT}") ;;',
  'esac',
  'case "$LEDGER_RESULT" in',
  '  success) ;;',
  '  skipped) [ "$exempt" = true ] || { [ "$RUN" = false ] && [ "$VISUAL" = false ] && [ "$HERMES" = false ]; } || problems+=("the acceptance ledger is skipped with run=${RUN}, visual=${VISUAL}, hermes=${HERMES}") ;;',
  '  *) problems+=("the acceptance ledger is ${LEDGER_RESULT}") ;;',
  'esac',
  'if [ "${#problems[@]}" -gt 0 ]; then',
  '  for p in "${problems[@]}"; do echo "::error title=Build & Test::${p}"; done',
  '  exit 1',
  'fi',
  '',
].join('\n');
/** The test job's condition: the heavy gate, or create-gco-app's release PR. The nightly runs every shard on every full run. */
const TEST_IF = `\${{ (${HEAVY}) || github.head_ref == '${RELEASE_BRANCH}' }}`;
/**
 * The test job's matrix: every key of the map under the heavy gate, in the map's order, and the cli.e2e shard alone off
 * it, which only the release PR reaches. A key missing from the heavy list would drop its packages' tests silently.
 */
function testMatrix(shardKeys: readonly string[]): string {
  return `\${{ fromJSON((${HEAVY}) && '${JSON.stringify(shardKeys)}' || '["create-gco-app-cli-e2e"]') }}`;
}
const RUN_TESTS_STEP = 'Run tests (if test scripts exist)';
/**
 * The shard's test command, pinned whole: `|| true` would pass a shard whose tests failed, and a
 * fixed filter or a dropped export would pass a shard that ran the wrong tests.
 */
const RUN_TESTS_RUN = [
  'SHARD_FILTER="$(node ci-test-shards.mjs filter "$SHARD")"',
  'GCO_VITEST_SHARD="$(node ci-test-shards.mjs vitest-shard "$SHARD")"',
  'GCO_VITEST_FILE="$(node ci-test-shards.mjs vitest-file "$SHARD")"',
  'GCO_VITEST_EXCLUDE="$(node ci-test-shards.mjs vitest-exclude "$SHARD")"',
  'export GCO_VITEST_SHARD GCO_VITEST_FILE GCO_VITEST_EXCLUDE',
  'pnpm -r --workspace-concurrency=1 --filter "$SHARD_FILTER" --if-present run test',
  '',
].join('\n');
/**
 * The acceptance parity guards, each pinned whole: a dropped step, a narrowed filter, a changed `if`
 * or a dropped capability declaration each lets a parity break through. `!cancelled()` runs every
 * guard after an earlier one went red, so one run names every break. The guards run on the `checks` entry alone; the
 * structure step on every entry that holds files, the `checks` entry included (gco-devkit#1340).
 */
const PARITY_CHECKS_IF = '${{ !cancelled() && matrix.checks }}';
const PARITY_STRUCTURE_IF = "${{ !cancelled() && matrix.files != '' }}";
/** The structure entry's run step. */
const PARITY_STRUCTURE_STEP = "Run the entry's structure files";
/** Its `run`: the entry's files alone, its ledger and times named by the entry. */
const PARITY_STRUCTURE_RUN = [
  'export GCO_VITEST_SHARD="parity-${NAME}"',
  'export GCO_ACCEPTANCE_JSON_REPORT="${GITHUB_WORKSPACE}/tools/create-gco-app/acceptance/.out/times-parity-${NAME}.json"',
  'read -ra files <<< "$FILES"',
  'pnpm -C tools/create-gco-app exec vitest run --config vitest.acceptance.config.ts "${files[@]}"',
  '',
].join('\n');
/** The job's own pins: the planner's flag and matrix, every entry reporting. */
const PARITY_JOB_IF = "${{ needs.planner.outputs.parity == 'true' }}";
const PARITY_MATRIX = '${{ fromJSON(needs.planner.outputs.parity-matrix) }}';
/** The structure entry's upload, its `uses` ref blanked: the times feed `durations.json`, the ledger the check. */
const PARITY_UPLOAD = {
  name: 'Upload the structure times and the ledger',
  if: PARITY_STRUCTURE_IF,
  uses: 'actions/upload-artifact',
  with: {
    name: 'acceptance-parity-${{ matrix.name }}',
    path: 'tools/create-gco-app/acceptance/.out/times-*.json\ntools/create-gco-app/acceptance/.out/ledger-*.json\n',
    'if-no-files-found': 'error',
    'include-hidden-files': true,
    'retention-days': 30,
  },
};
/** The step that fetches the commit the run's tree was built on to refs/parity/base (gco-devkit#1230). */
const PARITY_BASE_STEP = 'Fetch the base commit for the mapped inventory check';
/** Its `run`, pinned whole: a fetch of `refs/heads/main` here compares a run with a main that moved after it. */
const PARITY_BASE_RUN = [
  'git update-ref -d refs/parity/base',
  'case "$EVENT_NAME" in',
  '  push) base="$PUSH_BEFORE" ;;',
  '  pull_request)',
  '    head="$(git rev-parse HEAD)"',
  '    git fetch --no-tags --depth=2 origin "$head"',
  '    if ! git rev-parse --verify --quiet "${head}^2" >/dev/null; then',
  '      echo "::error title=Acceptance parity::the pull_request checkout ${head} is not a merge commit"',
  '      exit 1',
  '    fi',
  '    base="$(git rev-parse --verify "${head}^1")"',
  '    ;;',
  '  *)',
  '    echo "::error title=Acceptance parity::no parity base is defined for a ${EVENT_NAME} event"',
  '    exit 1',
  '    ;;',
  'esac',
  'case "$base" in',
  "  '' | 0000000000000000000000000000000000000000)",
  '    echo "::error title=Acceptance parity::the ${EVENT_NAME} event names no base commit"',
  '    exit 1',
  '    ;;',
  'esac',
  'git fetch --no-tags --depth=1 origin "+${base}:refs/parity/base"',
  'echo "Parity base: ${base} (${EVENT_NAME})"',
  '',
].join('\n');
/** Where the parity job's collect step keeps the acceptance listing for the inventory check. */
const PARITY_LISTING = '"$RUNNER_TEMP/acceptance-listing.json"';
const PARITY_STEPS: readonly {
  name: string;
  if: string;
  run: string;
  env?: Record<string, string>;
}[] = [
  {
    name: 'Collect the acceptance suite',
    if: PARITY_CHECKS_IF,
    run: `pnpm -C tools/create-gco-app test:acceptance:collect --out ${PARITY_LISTING}`,
  },
  {
    // Its behaviour per event is executed in devkit-parity-base.unit.test.ts (gco-devkit#1230).
    name: PARITY_BASE_STEP,
    if: PARITY_CHECKS_IF,
    run: PARITY_BASE_RUN,
    env: {
      EVENT_NAME: '${{ github.event_name }}',
      PUSH_BEFORE: '${{ github.event.before }}',
    },
  },
  {
    name: 'Check the acceptance inventory and scaffold list',
    if: PARITY_CHECKS_IF,
    // One listing per execution: the check reads the file the collect step wrote (gco-devkit#1340).
    run: `pnpm -C tools/create-gco-app acceptance:inventory:check --base refs/parity/base --acceptance-listing ${PARITY_LISTING}`,
  },
  {
    name: 'Lint the acceptance files',
    if: PARITY_CHECKS_IF,
    run: 'pnpm -C tools/create-gco-app exec eslint acceptance',
  },
  {
    name: PARITY_STRUCTURE_STEP,
    if: PARITY_STRUCTURE_IF,
    run: PARITY_STRUCTURE_RUN,
    // Every capability declared: the skip check allows no skip, and an absent Docker throws in its gate.
    env: {
      NAME: '${{ matrix.name }}',
      FILES: '${{ matrix.files }}',
      GCO_ACCEPTANCE_CAPS: 'node,pnpm,go,docker,docker-dind,browsers',
      GCO_SKIP_SHARED_SCAFFOLDS: '1',
    },
  },
];
/**
 * The setup steps, each pinned whole but for the versions Renovate moves (the `@ref` of `uses` and
 * `node-version`): an `acceptance:inventory:write` appended to the install, or an `env` on a setup step,
 * would make a guard pass by construction.
 */
const PARITY_SETUP: readonly Record<string, unknown>[] = [
  { name: 'Checkout', uses: 'actions/checkout' },
  { name: 'Setup pnpm', uses: 'pnpm/action-setup' },
  {
    name: 'Setup Node.js',
    uses: 'actions/setup-node',
    with: {
      'node-version': '<version>',
      cache: "${{ runner.environment == 'github-hosted' && 'pnpm' || '' }}",
    },
  },
  { name: 'Install dependencies', run: 'node ci-install.mjs --frozen-lockfile' },
  {
    name: 'Setup Docker Compose',
    if: "${{ matrix.files != '' }}",
    uses: './.github/actions/setup-docker-compose',
  },
];
/** A setup step with its Renovate-moved versions blanked, for comparison with its pin. */
function setupShape(step: Record<string, unknown>): Record<string, unknown> {
  const shape: Record<string, unknown> = { ...step };
  if (typeof shape['uses'] === 'string') shape['uses'] = shape['uses'].replace(/@.*$/, '');
  const withs = shape['with'];
  if (withs !== null && typeof withs === 'object' && 'node-version' in withs) {
    shape['with'] = { ...withs, 'node-version': '<version>' };
  }
  return shape;
}
/** A value as JSON with every object's keys sorted, so key order does not count. */
function canonical(value: unknown): string {
  if (value === null || typeof value !== 'object' || Array.isArray(value))
    return JSON.stringify(value);
  const entries = Object.entries(value).sort(([a], [b]) => a.localeCompare(b));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(',')}}`;
}
/**
 * The job's steps, by name and in order: an extra step, such as one running `acceptance:inventory:write`
 * before the check, would make a guard pass by construction.
 */
const PARITY_STEP_NAMES = [
  ...PARITY_SETUP.map((step) => String(step['name'])),
  ...PARITY_STEPS.map((step) => step.name),
  PARITY_UPLOAD.name,
];
/** What the pinned guard commands run: `tools/create-gco-app/package.json`'s script bodies. */
const PARITY_SCRIPTS: Readonly<Record<string, string>> = {
  'test:acceptance:collect':
    'tsx scripts/acceptance-inventory.ts collect',
  'acceptance:inventory:check': 'tsx scripts/acceptance-inventory.ts check',
};

/** Every parity script whose body departs from its pin. */
function parityScriptProblems(pkg: { scripts?: Record<string, unknown> }): string[] {
  return Object.entries(PARITY_SCRIPTS)
    .filter(([name, body]) => pkg.scripts?.[name] !== body)
    .map(([name]) => `create-gco-app script ${name} does not run its pinned body`);
}
/** The keys a parity guard step may carry. */
const PARITY_STEP_KEYS = new Set(['name', 'if', 'env', 'run']);

/** The only keys the gate and test steps may carry: an `if`, `shell` or `continue-on-error` could each turn a red into a pass. */
const STEP_KEYS = new Set(['name', 'env', 'run']);

/** The keys of a step beyond `name`, `env` and `run`. */
function extraKeys(step: object | undefined): string[] {
  return Object.keys(step ?? {}).filter((k) => !STEP_KEYS.has(k));
}

interface Job {
  name?: unknown;
  'runs-on'?: unknown;
  env?: Record<string, unknown>;
  needs?: unknown;
  if?: unknown;
  'timeout-minutes'?: unknown;
  defaults?: unknown;
  permissions?: unknown;
  outputs?: unknown;
  strategy?: { 'fail-fast'?: unknown; matrix?: { shard?: unknown; [key: string]: unknown } };
  steps?: {
    name?: unknown;
    if?: unknown;
    shell?: unknown;
    uses?: unknown;
    run?: unknown;
    env?: Record<string, unknown>;
  }[];
}

async function read(file: string): Promise<string> {
  return readFile(path.join(DEVKIT_ROOT, file), 'utf8');
}

function jobsOf(doc: unknown): Record<string, Job> {
  return (doc as { jobs?: Record<string, Job> }).jobs ?? {};
}

/** Every way devkit-ci.yml's shard wiring departs from the map's shard keys. */
/**
 * The workflow's `concurrency`, pinned whole: one group per pull request, and only a pull request's later event cancels
 * its run. `cancel-in-progress: true` would also cancel a `push` to `main` mid-run; a group without the PR number would
 * let two pull requests cancel each other's acceptance runs.
 */
const CI_CONCURRENCY = {
  group: 'ci-${{ github.event.pull_request.number || github.sha }}',
  'cancel-in-progress': "${{ github.event_name == 'pull_request' }}",
};

function shardWiringProblems(doc: unknown, shardKeys: string[]): string[] {
  const jobs = jobsOf(doc);
  const problems: string[] = [];
  for (const key of Object.keys((doc as { env?: object }).env ?? {}))
    if (!WORKFLOW_ENV_KEYS.includes(key) && key !== ALLOW_SKIPS_ENV) problems.push(`the workflow env sets ${key}`);
  if (canonical((doc as { concurrency?: unknown }).concurrency) !== canonical(CI_CONCURRENCY))
    problems.push('the workflow concurrency is not the pinned per-PR group');
  // A `defaults.run.shell` such as `bash -c true {0}` would run neither pinned step's text.
  if ((doc as { defaults?: unknown }).defaults !== undefined)
    problems.push('the workflow sets defaults');
  for (const id of [
    'test',
    'ci',
    'acceptance-parity',
    'planner',
    'acceptance',
    'acceptance-hosted',
    'acceptance-ledger',
  ]) {
    if (jobs[id]?.defaults !== undefined) problems.push(`job ${id} sets defaults`);
  }
  const test = jobs['test'];
  const aggregate = jobs['ci'];
  if (test === undefined) return ['no `test` job'];
  if (aggregate === undefined) return ['no `ci` job'];

  if (test.strategy?.matrix?.shard !== testMatrix(shardKeys))
    problems.push(`the test matrix is not every key of ${MAP} under the heavy gate and cli.e2e alone off it`);
  const matrixKeys = Object.keys(test.strategy?.matrix ?? {});
  if (matrixKeys.join(',') !== 'shard') {
    problems.push(`the test matrix has keys ${matrixKeys.join(', ')}, not only shard`);
  }
  if (test.strategy?.['fail-fast'] !== false)
    problems.push('the test matrix does not set fail-fast: false');
  if (test.if !== TEST_IF) problems.push('the test job does not run on the heavy gate or the release PR alone');
  if (test.needs !== undefined) problems.push('the test job needs another job');

  const run = test.steps?.find((s) => s.name === RUN_TESTS_STEP);
  if (run?.env?.['SHARD'] !== '${{ matrix.shard }}')
    problems.push('the test step does not take SHARD from matrix.shard');
  if (run?.run !== RUN_TESTS_RUN)
    problems.push(`the test step does not run the pinned command over ${MAP}`);
  for (const key of extraKeys(run)) problems.push(`the test step carries ${key}`);

  if (aggregate.name !== 'Build & Test') problems.push('the ci job is not named Build & Test');
  const needs = Array.isArray(aggregate.needs) ? aggregate.needs : [];
  for (const need of GATE_NEEDS) {
    if (!needs.includes(need)) problems.push(`Build & Test does not need ${need}`);
  }
  if (aggregate.if !== '${{ always() }}') {
    problems.push('Build & Test does not run with always(), so a failed shard would skip it');
  }
  // The gate's exact form: each result read from `needs` into the env and compared with `success`, so a
  // failed, cancelled or timed-out job fails it. `= failure` would pass a cancelled shard, and an `if` on
  // the step, or an early `exit 0`, would let any result through.
  const gate = aggregate.steps?.find((s) => s.name === GATE_STEP);
  for (const [variable, value] of Object.entries(GATE_ENV)) {
    if (gate?.env?.[variable] !== value)
      problems.push(`Build & Test does not read ${value} into ${variable}`);
  }
  for (const variable of Object.keys(gate?.env ?? {}).filter((k) => !(k in GATE_ENV)))
    problems.push(`Build & Test's gate step sets ${variable}`);
  if (gate?.run !== GATE_RUN)
    problems.push('the Build & Test gate step does not run the pinned comparison');
  for (const step of aggregate.steps ?? []) {
    for (const key of extraKeys(step))
      problems.push(`Build & Test step "${String(step.name)}" carries ${key}`);
  }

  for (const id of [
    'setup',
    'test',
    'acceptance-parity',
    'ci',
    'planner',
    'acceptance',
    'acceptance-hosted',
    'acceptance-ledger',
  ]) {
    if (typeof jobs[id]?.['timeout-minutes'] !== 'number')
      problems.push(`job ${id} sets no timeout-minutes`);
  }
  problems.push(...parityStepProblems(jobs['acceptance-parity']));
  // The skip allowance reaches every step from the workflow's or the job's env and turns the reporter off.
  if ((doc as { env?: Record<string, unknown> }).env?.[ALLOW_SKIPS_ENV] !== undefined)
    problems.push(`the workflow sets ${ALLOW_SKIPS_ENV}`);
  if (jobs['acceptance-parity']?.env?.[ALLOW_SKIPS_ENV] !== undefined)
    problems.push(`acceptance parity sets ${ALLOW_SKIPS_ENV}`);
  problems.push(...acceptanceRunProblems(jobs));
  problems.push(...plannerProblems(jobs));
  problems.push(...hostedJobProblems(jobs['acceptance-hosted']));
  problems.push(...ledgerJobProblems(jobs['acceptance-ledger']));
  return problems;
}

/** The ledger job's pinned parts: what it waits for, when it runs, the check, the record and its upload. */
const LEDGER_NEEDS = ['planner', 'acceptance', 'acceptance-hosted'];
/** `!cancelled()`: a red entry still has its ledgers checked, so a ledger missing from a red run is named. */
const LEDGER_IF =
  `\${{ !cancelled() && (${HEAVY}) && github.event_name == 'pull_request' && !github.event.pull_request.draft && (needs.planner.outputs.run == 'true' || needs.planner.outputs.visual == 'true' || needs.planner.outputs.hermes == 'true') }}`;
/** The lane ledgers alone (`ledger-<lane>-<shard>.json`): the parity entries' `ledger-parity-*` stay out. */
const LEDGER_GLOB =
  'ledgers=("${RUNNER_TEMP}"/acceptance-run/ledger-shared-*.json "${RUNNER_TEMP}"/acceptance-run/ledger-private-*.json)';
const LEDGER_DOWNLOAD = {
  name: "Download the run's artifacts",
  uses: 'actions/download-artifact@v8',
  with: {
    pattern: 'acceptance-*',
    path: '${{ runner.temp }}/acceptance-run',
    'merge-multiple': true,
  },
};
const LEDGER_CHECK = {
  name: 'Check the union of the ledgers',
  // The planner's selection: the check requires only the CI steps a selected file pins.
  env: { SELECTED: '${{ needs.planner.outputs.selected }}' },
  run: [
    'shopt -s nullglob',
    LEDGER_GLOB,
    'echo "Ledgers: ${ledgers[*]}"',
    'pnpm -C tools/create-gco-app acceptance:ledger:check --selected "$SELECTED" "${ledgers[@]}"',
    '',
  ].join('\n'),
};
const LEDGER_RECORD = {
  name: 'Record what the run covered',
  run: [
    'shopt -s nullglob',
    LEDGER_GLOB,
    `tree="$(git rev-parse 'HEAD^{tree}')"`,
    'record="${RUNNER_TEMP}/acceptance-record/run.json"',
    'mkdir -p "$(dirname "$record")"',
    'pnpm -C tools/create-gco-app acceptance:run:record --tree "$tree" --out "$record" "${ledgers[@]}"',
    `kind="$(node -p 'JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8")).full ? "full" : "partial"' "$record")"`,
    'echo "RECORD_NAME=acceptance-${kind}-${tree}" >> "$GITHUB_ENV"',
    '',
  ].join('\n'),
};
const LEDGER_UPLOAD = {
  name: 'Upload the record',
  uses: 'actions/upload-artifact@v7',
  with: {
    name: '${{ env.RECORD_NAME }}',
    path: '${{ runner.temp }}/acceptance-record/run.json',
    'if-no-files-found': 'error',
    'retention-days': 90,
  },
};

/** Every way the ledger job departs from its pins. Its last four steps are pinned whole, in order. */
function ledgerJobProblems(job: Job | undefined): string[] {
  if (job === undefined) return ['no `acceptance-ledger` job'];
  const problems: string[] = [];
  if (canonical(job.needs) !== canonical(LEDGER_NEEDS))
    problems.push('acceptance-ledger does not need the planner and the three acceptance jobs');
  if (job.if !== LEDGER_IF) problems.push('acceptance-ledger does not run on its pinned condition');
  const tail = (job.steps ?? []).slice(-4);
  const pinned = [LEDGER_DOWNLOAD, LEDGER_CHECK, LEDGER_RECORD, LEDGER_UPLOAD];
  pinned.forEach((pin, i) => {
    if (canonical(tail[i]) !== canonical(pin))
      problems.push(
        `acceptance-ledger step ${String(i + 1)} of the last four is not "${pin.name}" as pinned`,
      );
  });
  return problems;
}

/** The planner's pinned parts: what it may read, what it outputs and the step that decides. */
const PLANNER_PERMISSIONS = { contents: 'read', actions: 'read' };
const PLANNER_OUTPUTS = {
  run: '${{ steps.changes.outputs.run }}',
  visual: '${{ steps.changes.outputs.visual }}',
  hermes: '${{ steps.changes.outputs.hermes }}',
  parity: '${{ steps.changes.outputs.parity }}',
  selected: '${{ steps.changes.outputs.selected }}',
  matrix: '${{ steps.pack.outputs.matrix }}',
  'parity-matrix': '${{ steps.pack.outputs.parity-matrix }}',
};
const CHANGES_STEP = 'Decide which acceptance work this run needs';
/**
 * The planner's steps, in order, each by name, action and inputs, with the versions Renovate moves blanked
 * (`setupShape`). It installs nothing, so a green run's acceptance starts as soon as the planner's checkout and Node are
 * up: the planner reads the catalog with Node built-ins only. An input such as `run_install` on Setup pnpm is an install.
 */
const PLANNER_STEPS: readonly Record<string, unknown>[] = [
  { name: 'Checkout', uses: 'actions/checkout', with: { 'fetch-depth': 2 } },
  { name: 'Setup pnpm', uses: 'pnpm/action-setup' },
  { name: 'Setup Node.js', uses: 'actions/setup-node', with: { 'node-version': '<version>' } },
  { name: CHANGES_STEP },
  { name: 'Pack the acceptance matrix' },
];
/** A planner step's name, action and inputs, as `PLANNER_STEPS` pins them. */
function plannerShape(step: Record<string, unknown>): Record<string, unknown> {
  const picked = Object.entries({ name: step['name'], uses: step['uses'], with: step['with'] });
  return setupShape(Object.fromEntries(picked.filter(([, value]) => value !== undefined)));
}
/**
 * The only lines a planner step's `run` may hold, besides blank lines and comments: an allow-list taken from today's
 * two planner runs, not a list of forbidden tools, so a package manager under any name or alias fails it.
 * - `set -euo pipefail`;
 * - an `echo` of a double-quoted string holding only text and `$NAME`/`${NAME}` expansions (no command substitution),
 *   optionally appended to `"$GITHUB_OUTPUT"` or `"$GITHUB_STEP_SUMMARY"`;
 * - `node tools/create-gco-app/scripts/acceptance-changes.mjs` or `acceptance-shards.mjs` with plain or `--flag`
 *   arguments and quoted `"$NAME"` expansions, bare or as `name="$(…)"`.
 * What runs those lines is pinned here too: each script step's keys (`SCRIPT_STEP_KEYS`, so no `shell`), its env, the
 * planner job's keys (`PLANNER_JOB_KEYS`, so no job `env`), the workflow's env keys, and no `defaults` at either level.
 * What the scripts themselves spawn is guarded in `scripts/acceptance-changes.unit.test.ts`: a static walk of their
 * import graph (only `acceptance-changes.mjs` imports `node:child_process`, and it spawns only `git`, `pnpm` with a
 * literal `ls`, and `githubApi`'s inline `process.execPath` child), and both CLIs run end to end under recording
 * shims, which must see only `pnpm ls`.
 */
const PLANNER_SCRIPT = String.raw`node tools/create-gco-app/scripts/acceptance-(?:changes|shards)\.mjs(?: (?:[\w.=-]+|"\$[A-Z_]+"))*`;
const PLANNER_RUN_LINES: readonly RegExp[] = [
  /^set -euo pipefail$/,
  /^echo "(?:[^"`$\\]|\$\{?[A-Za-z_]\w*\}?)*"(?: >> "\$(?:GITHUB_OUTPUT|GITHUB_STEP_SUMMARY)")?$/,
  new RegExp(`^${PLANNER_SCRIPT}$`),
  new RegExp(`^[a-z_]+="\\$\\(${PLANNER_SCRIPT}\\)"$`),
];
/** The lines of a planner `run` outside the allow-list (`PLANNER_RUN_LINES`). */
function plannerRunStrays(run: string): string[] {
  return run
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '' && !line.startsWith('#'))
    .filter((line) => !PLANNER_RUN_LINES.some((allowed) => allowed.test(line)));
}
/** `pipefail` and `-u` with `-e`: a failing call in a pipe, or an unset variable, fails the step. */
const CHANGES_RUN = 'set -euo pipefail\nnode tools/create-gco-app/scripts/acceptance-changes.mjs\n';
/**
 * The keys a planner script step may carry, an allow-list: a `shell`, `working-directory`, `if` or
 * `continue-on-error` would change how, where or whether the pinned lines run.
 */
const SCRIPT_STEP_KEYS: readonly string[] = ['name', 'id', 'env', 'run'];
/**
 * The keys the planner job may carry, an allow-list (its `if` and `defaults` have their own checks): no `env` (a
 * `NODE_OPTIONS` there preloads a module into both planner scripts), no `container` or `services`.
 */
const PLANNER_JOB_KEYS: readonly string[] = ['name', 'runs-on', 'timeout-minutes', 'permissions', 'outputs', 'steps'];
const PACK_STEP = 'Pack the acceptance matrix';
const PACK_ENV = { SELECTED: '${{ steps.changes.outputs.selected }}' };
/**
 * The keys of the workflow-level env every job inherits, the planner's included, an allow-list: a `NODE_OPTIONS` there
 * would preload a module into both planner scripts (`ALLOW_SKIPS_ENV` has its own check). Workflow and job `defaults`
 * have their own checks.
 */
const WORKFLOW_ENV_KEYS: readonly string[] = ['FFMPEG_BIN'];
const CHANGES_ENV = {
  PR_HEAD_SHA: '${{ github.event.pull_request.head.sha }}',
  PR_HEAD_REF: '${{ github.event.pull_request.head.ref }}',
  GH_TOKEN: '${{ github.token }}',
};
/** Each acceptance job's condition: under the heavy gate, a pull request out of draft whose planner set the job's flag. */
const ACCEPTANCE_IFS: Readonly<Record<string, string>> = {
  acceptance: `\${{ (${HEAVY}) && github.event_name == 'pull_request' && !github.event.pull_request.draft && needs.planner.outputs.run == 'true' }}`,
  'acceptance-hosted': `\${{ (${HEAVY}) && github.event_name == 'pull_request' && !github.event.pull_request.draft && (needs.planner.outputs.visual == 'true' || needs.planner.outputs.hermes == 'true') }}`,
};
const ACCEPTANCE_MATRIX = '${{ fromJSON(needs.planner.outputs.matrix) }}';
/** The GitHub-hosted, billed suite jobs: they wait for the fleet's `setup` and `test`, so a red fleet costs them nothing. */
const HOSTED_ACCEPTANCE_JOBS: readonly string[] = ['acceptance-hosted'];
const HOSTED_RUN_STEP = 'Run the selected hosted files';
const HOSTED_CHECK_STEP = 'Require a pass from each selected file';
const HOSTED_REPORT = '${{ github.workspace }}/tools/create-gco-app/acceptance/.out/times-hosted.json';
/** One vitest invocation over the selected files, pinned whole: no selection must never widen to the whole lane. */
const HOSTED_RUN = [
  'files=()',
  'if [ "$VISUAL" = true ]; then files+=(acceptance/tests/run-website-visual.acceptance.test.ts); fi',
  'if [ "$HERMES" = true ]; then files+=(acceptance/tests/run-mobile-hermes-export.acceptance.test.ts); fi',
  'if [ "${#files[@]}" -eq 0 ]; then echo "::error title=Hosted acceptance::no file selected"; exit 1; fi',
  'pnpm -C tools/create-gco-app test:acceptance:shared "${files[@]}"',
  '',
].join('\n');
const HOSTED_RUN_ENV = {
  GCO_ACCEPTANCE_CAPS: 'node,pnpm,go,docker,docker-dind,browsers',
  GCO_VITEST_SHARD: 'hosted',
  GCO_ACCEPTANCE_JSON_REPORT: HOSTED_REPORT,
  VISUAL: '${{ needs.planner.outputs.visual }}',
  HERMES: '${{ needs.planner.outputs.hermes }}',
};
const HOSTED_CHECK = {
  name: HOSTED_CHECK_STEP,
  if: '${{ !cancelled() }}',
  env: {
    REPORT: HOSTED_REPORT,
    VISUAL: '${{ needs.planner.outputs.visual }}',
    HERMES: '${{ needs.planner.outputs.hermes }}',
  },
  run: 'node tools/create-gco-app/scripts/acceptance-hosted-check.mjs "$REPORT" "$VISUAL" "$HERMES"\n',
};
/** Steps only the visual file needs: a Hermes-only run neither installs a browser nor receives the registry login. */
const HOSTED_VISUAL_ONLY_STEPS = ["Install the scaffolds' Playwright Chromium", 'Log in to ghcr.io'];
const HOSTED_VISUAL_IF = "${{ needs.planner.outputs.visual == 'true' }}";

/** Every way the merged job's run, per-file check or visual-only steps depart from their pins. */
function hostedJobProblems(job: Job | undefined): string[] {
  if (job === undefined) return [];
  const problems: string[] = [];
  const steps = job.steps ?? [];
  const names = steps.map((s) => String(s.name));
  const runs = steps.filter((s) => s.name === HOSTED_RUN_STEP);
  if (runs.length !== 1) problems.push(`acceptance-hosted runs "${HOSTED_RUN_STEP}" ${String(runs.length)} times`);
  else {
    if (runs[0]!.run !== HOSTED_RUN) problems.push('acceptance-hosted does not run its pinned command');
    if (canonical(runs[0]!.env) !== canonical(HOSTED_RUN_ENV))
      problems.push('acceptance-hosted does not set its pinned run env');
    if (Object.keys(runs[0]!).some((k) => !['name', 'env', 'run'].includes(k)))
      problems.push('the hosted run step carries more than its name, env and run');
  }
  const checks = steps.filter((s) => s.name === HOSTED_CHECK_STEP);
  if (checks.length !== 1 || canonical(checks[0]) !== canonical(HOSTED_CHECK))
    problems.push(`acceptance-hosted step "${HOSTED_CHECK_STEP}" departs from its pin`);
  else if (names.indexOf(HOSTED_CHECK_STEP) < names.indexOf(HOSTED_RUN_STEP))
    problems.push('acceptance-hosted checks the files before it runs them');
  for (const name of HOSTED_VISUAL_ONLY_STEPS) {
    if (steps.find((s) => s.name === name)?.if !== HOSTED_VISUAL_IF)
      problems.push(`acceptance-hosted step "${name}" does not run on the visual flag`);
  }
  return problems;
}
const HOSTED_ACCEPTANCE_NEEDS = ['planner', 'setup', 'test'];

/** One planner job's pins and how its problems name it: devkit-ci.yml's, or the nightly's. */
interface PlannerPins {
  /** Its steps, in order, as `PLANNER_STEPS` pins devkit-ci.yml's. */
  readonly steps: readonly Record<string, unknown>[];
  readonly changesStep: string;
  /** The job's own keys that a check of the caller's covers, so the allow-list leaves them out. */
  readonly ownKeys: readonly string[];
  readonly job: string;
  readonly changes: string;
  readonly pack: string;
}
const DEVKIT_CI_PLANNER: PlannerPins = {
  steps: PLANNER_STEPS,
  changesStep: CHANGES_STEP,
  ownKeys: ['if', 'defaults'],
  job: 'the planner',
  changes: 'the changes step',
  pack: 'the pack step',
};
/**
 * A planner job's steps by name, action and inputs, each `run` line against `PLANNER_RUN_LINES`, its keys against
 * `PLANNER_JOB_KEYS`, and its changes and pack steps' keys against `SCRIPT_STEP_KEYS`, the pack step's id and env
 * besides. The changes step's command and env are the caller's, since the two workflows set different env.
 */
function plannerJobProblems(planner: Job, pins: PlannerPins): string[] {
  const problems: string[] = [];
  const steps = planner.steps ?? [];
  const names = steps.map((s) => String(s.name));
  if (names.join('\n') !== pins.steps.map((pin) => String(pin['name'])).join('\n'))
    problems.push(`${pins.job} runs steps ${names.join(', ')}, not the pinned list`);
  else
    steps.forEach((step, i) => {
      if (canonical(plannerShape(step)) !== canonical(pins.steps[i]))
        problems.push(`${pins.job} step "${String(step.name)}" is not its pinned action and inputs`);
    });
  for (const step of steps) {
    if (typeof step.run !== 'string') continue;
    for (const line of plannerRunStrays(step.run))
      problems.push(`${pins.job} step "${String(step.name)}" runs a line off the allow-list: ${line}`);
  }
  for (const key of Object.keys(planner).filter((k) => !PLANNER_JOB_KEYS.includes(k) && !pins.ownKeys.includes(k)))
    problems.push(`${pins.job} job carries ${key}`);
  const changes = steps.filter((s) => s.name === pins.changesStep);
  if (changes.length === 1)
    for (const key of Object.keys(changes[0]!).filter((k) => !SCRIPT_STEP_KEYS.includes(k)))
      problems.push(`${pins.changes} carries ${key}`);
  const packs = steps.filter((s) => s.name === PACK_STEP);
  if (packs.length !== 1)
    problems.push(`${pins.job} runs "${PACK_STEP}" ${String(packs.length)} times, not once`);
  else {
    const step = packs[0]!;
    if ((step as { id?: unknown }).id !== 'pack') problems.push(`${pins.pack} is not id pack`);
    if (canonical(step.env ?? {}) !== canonical(PACK_ENV))
      problems.push(`${pins.pack} does not set exactly SELECTED from the changes step`);
    for (const key of Object.keys(step).filter((k) => !SCRIPT_STEP_KEYS.includes(k)))
      problems.push(`${pins.pack} carries ${key}`);
  }
  return problems;
}
/**
 * Every way the planner and the jobs it drives depart from their pins. The planner has no `if`, so it runs on every
 * event, drafts included; each acceptance job needs it and runs only on its flag; the fleet matrix is the planner's.
 */
function plannerProblems(jobs: Record<string, Job>): string[] {
  const planner = jobs['planner'];
  if (planner === undefined) return ['no `planner` job'];
  const problems: string[] = [];
  if (planner.if !== undefined)
    problems.push('the planner carries an if, so some event would skip it');
  if (canonical(planner.permissions) !== canonical(PLANNER_PERMISSIONS))
    problems.push('the planner does not hold exactly contents: read and actions: read');
  if (canonical(planner.outputs) !== canonical(PLANNER_OUTPUTS))
    problems.push('the planner does not output its flags and matrices from its steps');
  problems.push(...plannerJobProblems(planner, DEVKIT_CI_PLANNER));
  const changes = (planner.steps ?? []).filter((s) => s.name === CHANGES_STEP);
  if (changes.length !== 1)
    problems.push(`the planner runs "${CHANGES_STEP}" ${String(changes.length)} times, not once`);
  else {
    const step = changes[0]!;
    if (step.run !== CHANGES_RUN) problems.push('the changes step does not run its pinned command');
    if (canonical(step.env ?? {}) !== canonical(CHANGES_ENV))
      problems.push('the changes step does not set its pinned env');
  }
  for (const [id, condition] of Object.entries(ACCEPTANCE_IFS)) {
    const job = jobs[id];
    if (job === undefined) continue;
    if (HOSTED_ACCEPTANCE_JOBS.includes(id)) {
      if (canonical(job.needs) !== canonical(HOSTED_ACCEPTANCE_NEEDS))
        problems.push(`${id} does not need exactly the planner, setup and test`);
    } else if (job.needs !== 'planner') problems.push(`${id} does not need the planner alone`);
    if (job.if !== condition) problems.push(`${id} does not run on its pinned condition`);
  }
  if ((jobs['acceptance']?.strategy?.matrix as unknown) !== ACCEPTANCE_MATRIX)
    problems.push("acceptance's matrix is not the planner's");
  if (jobs['acceptance']?.strategy?.['fail-fast'] !== false)
    problems.push('the acceptance matrix does not set fail-fast: false');
  return problems;
}

/** The jobs that run the build and run tiers: each is a full-suite run and may allow no skip. */
const ACCEPTANCE_RUN_JOBS = ['acceptance', 'acceptance-hosted'] as const;

/**
 * Every way a job that runs the suite's tiers could let a skip through: the allowance set on the job or on any of
 * its steps, or a step that runs vitest without declaring every capability.
 */
function acceptanceRunProblems(jobs: Record<string, Job>): string[] {
  const problems: string[] = [];
  for (const id of ACCEPTANCE_RUN_JOBS) {
    const job = jobs[id];
    if (job === undefined) {
      problems.push(`no \`${id}\` job`);
      continue;
    }
    if (job.env?.[ALLOW_SKIPS_ENV] !== undefined) problems.push(`${id} sets ${ALLOW_SKIPS_ENV}`);
    for (const step of job.steps ?? []) {
      if (step.env?.[ALLOW_SKIPS_ENV] !== undefined)
        problems.push(`${id} step "${String(step.name)}" sets ${ALLOW_SKIPS_ENV}`);
      if (typeof step.run !== 'string' || !/\btest:acceptance:/.test(step.run)) continue;
      const caps = step.env?.[CAPABILITIES_ENV];
      const declared = (typeof caps === 'string' ? caps : '').split(',').sort();
      if (declared.join(',') !== [...ALL_CAPABILITIES].sort().join(','))
        problems.push(`${id} step "${String(step.name)}" does not declare every capability`);
    }
  }
  return problems;
}

/** Every way the acceptance-parity job's guard steps depart from their pins. */
function parityStepProblems(job: Job | undefined): string[] {
  if (job === undefined) return ['no `acceptance-parity` job'];
  const problems: string[] = [];
  if (job.needs !== 'planner') problems.push('acceptance-parity does not need the planner alone');
  if (job.if !== PARITY_JOB_IF)
    problems.push('acceptance-parity does not run on its pinned condition');
  if ((job.strategy?.matrix as unknown) !== PARITY_MATRIX)
    problems.push("acceptance-parity's matrix is not the planner's");
  if (job.strategy?.['fail-fast'] !== false)
    problems.push('the acceptance-parity matrix does not set fail-fast: false');
  const upload = (job.steps ?? []).find((s) => s.name === PARITY_UPLOAD.name);
  if (upload !== undefined && canonical(setupShape(upload)) !== canonical(PARITY_UPLOAD))
    problems.push(`acceptance parity step "${PARITY_UPLOAD.name}" departs from its pin`);
  const names = (job.steps ?? []).map((s) => String(s.name));
  if (names.join('\n') !== PARITY_STEP_NAMES.join('\n'))
    problems.push(`acceptance parity runs steps ${names.join(', ')}, not the pinned list`);
  for (const pin of PARITY_SETUP) {
    const step = (job.steps ?? []).find((s) => s.name === pin['name']);
    if (step !== undefined && canonical(setupShape(step)) !== canonical(pin))
      problems.push(`acceptance parity setup step "${String(pin['name'])}" departs from its pin`);
  }
  // A capability added to the probes and left undeclared reopens the skip check to every test.
  const structure = (job.steps ?? []).find((s) => s.name === PARITY_STRUCTURE_STEP);
  const caps = structure?.env?.[CAPABILITIES_ENV];
  const declared = (typeof caps === 'string' ? caps : '').split(',').sort();
  if (declared.join(',') !== [...ALL_CAPABILITIES].sort().join(','))
    problems.push(
      `the structure tier does not declare every capability (${ALL_CAPABILITIES.join(', ')})`,
    );
  for (const pin of PARITY_STEPS) {
    const steps = (job.steps ?? []).filter((s) => s.name === pin.name);
    if (steps.length !== 1) {
      problems.push(`acceptance parity runs "${pin.name}" ${String(steps.length)} times, not once`);
      continue;
    }
    const step = steps[0]!;
    if (step.run !== pin.run)
      problems.push(`acceptance parity step "${pin.name}" does not run its pinned command`);
    if (step.if !== pin.if)
      problems.push(`acceptance parity step "${pin.name}" does not run on ${pin.if}`);
    if (JSON.stringify(step.env ?? {}) !== JSON.stringify(pin.env ?? {}))
      problems.push(`acceptance parity step "${pin.name}" does not set its pinned env`);
    for (const key of Object.keys(step).filter((k) => !PARITY_STEP_KEYS.has(k)))
      problems.push(`acceptance parity step "${pin.name}" carries ${key}`);
  }
  return problems;
}

/** The job that cancelled a red create-gco-app Renovate first attempt is gone with PR acceptance off the gate. */
describe('acceptance-stop — gone with pull-request acceptance (galanov-and-co/gco-portfolio#236)', () => {
  it('the real workflow carries no stop job', async () => {
    expect(Object.keys(jobsOf(parseYamlDocument(await read(CI))))).not.toContain('acceptance-stop');
  });
});

describe('Build & Test — shards, map and aggregate agree (gco-devkit#1149)', () => {
  it('the real workflow runs every shard of the map behind one Build & Test', async () => {
    const keys = Object.keys((JSON.parse(await read(MAP)) as { shards: object }).shards);
    // Non-vacuity: the map has the shards the split was measured for.
    expect(keys).toEqual(
      expect.arrayContaining([
        'create-gco-app-1',
        'create-gco-app-2',
        'create-gco-app-cli-e2e',
        'i18n-1',
        'i18n-2',
      ]),
    );
    expect(shardWiringProblems(parseYamlDocument(await read(CI)), keys)).toEqual([]);
  });

  it('exactly one job in all workflows is named Build & Test', async () => {
    const named: string[] = [];
    for (const file of await workflowFiles(DEVKIT_ROOT)) {
      for (const [id, job] of Object.entries(jobsOf(parseYamlDocument(await read(file))))) {
        if (job.name === 'Build & Test') named.push(`${file}#${id}`);
      }
    }
    expect(named).toEqual([`${CI}#ci`]);
  });

  it('the guard scripts run their pinned bodies', async () => {
    const pkg = JSON.parse(await read('tools/create-gco-app/package.json')) as {
      scripts: Record<string, string>;
    };
    expect(parityScriptProblems(pkg)).toEqual([]);
    // Negative control: a collection that lists nothing would pass every RUN_ROWS check.
    const emptied = { scripts: { ...pkg.scripts, 'test:acceptance:collect': 'true' } };
    expect(parityScriptProblems(emptied)).toEqual([
      'create-gco-app script test:acceptance:collect does not run its pinned body',
    ]);
  });

  it('negative controls: each wiring break is named', async () => {
    const text = await read(CI);
    const keys = Object.keys((JSON.parse(await read(MAP)) as { shards: object }).shards);
    const doc = () => parseYamlDocument(text) as { jobs: Record<string, Job> };

    const matrixPin = `the test matrix is not every key of ${MAP} under the heavy gate and cli.e2e alone off it`;
    const dropped = doc();
    dropped.jobs['test']!.strategy!.matrix!.shard = String(dropped.jobs['test']!.strategy!.matrix!.shard).replace(
      ',"others"',
      '',
    );
    expect(shardWiringProblems(dropped, keys)).toEqual([matrixPin]);

    expect(shardWiringProblems(doc(), [...keys, 'new-shard'])).toEqual([matrixPin]);

    // Every shard off the gate too, or the heavy gate dropped: the private pull request would run them all again.
    const everyShard = doc();
    everyShard.jobs['test']!.strategy!.matrix!.shard = keys;
    expect(shardWiringProblems(everyShard, keys)).toEqual([matrixPin]);

    const noAlways = doc();
    delete noAlways.jobs['ci']!.if;
    expect(shardWiringProblems(noAlways, keys)).toEqual([
      'Build & Test does not run with always(), so a failed shard would skip it',
    ]);

    const noTestNeed = doc();
    noTestNeed.jobs['ci']!.needs = GATE_NEEDS.filter((n) => n !== 'test');
    expect(shardWiringProblems(noTestNeed, keys)).toEqual(['Build & Test does not need test']);

    // The shards on every pull request again, or not on the release PR: either way the pin names it.
    const testIfPin = 'the test job does not run on the heavy gate or the release PR alone';
    const everyEvent = doc();
    delete everyEvent.jobs['test']!.if;
    expect(shardWiringProblems(everyEvent, keys)).toEqual([testIfPin]);
    const oldIf = doc();
    oldIf.jobs['test']!.if = "${{ github.event_name == 'pull_request' }}";
    expect(shardWiringProblems(oldIf, keys)).toEqual([testIfPin]);
    const noRelease = doc();
    noRelease.jobs['test']!.if = `\${{ ${HEAVY} }}`;
    expect(shardWiringProblems(noRelease, keys)).toEqual([testIfPin]);
    const waits = doc();
    waits.jobs['test']!.needs = 'setup';
    expect(shardWiringProblems(waits, keys)).toEqual(['the test job needs another job']);

    // A run would cancel another pull request's.
    const cancelAll = doc() as ReturnType<typeof doc> & { concurrency: Record<string, unknown> };
    cancelAll.concurrency['cancel-in-progress'] = true;
    expect(shardWiringProblems(cancelAll, keys)).toEqual(['the workflow concurrency is not the pinned per-PR group']);
    const oneGroup = doc() as ReturnType<typeof doc> & { concurrency: Record<string, unknown> };
    oneGroup.concurrency['group'] = 'ci';
    expect(shardWiringProblems(oneGroup, keys)).toEqual(['the workflow concurrency is not the pinned per-PR group']);

    const noTimeout = doc();
    delete noTimeout.jobs['test']!['timeout-minutes'];
    expect(shardWiringProblems(noTimeout, keys)).toEqual(['job test sets no timeout-minutes']);

    const noSetupNeed = doc();
    noSetupNeed.jobs['ci']!.needs = GATE_NEEDS.filter((n) => n !== 'setup');
    expect(shardWiringProblems(noSetupNeed, keys)).toEqual(['Build & Test does not need setup']);

    // The acceptance parity guard dropped from the aggregate: its red would no longer block a merge.
    const noParityNeed = doc();
    noParityNeed.jobs['ci']!.needs = GATE_NEEDS.filter((n) => n !== 'acceptance-parity');
    expect(shardWiringProblems(noParityNeed, keys)).toEqual([
      'Build & Test does not need acceptance-parity',
    ]);

    const noParityTimeout = doc();
    delete noParityTimeout.jobs['acceptance-parity']!['timeout-minutes'];
    expect(shardWiringProblems(noParityTimeout, keys)).toEqual([
      'job acceptance-parity sets no timeout-minutes',
    ]);

    const parityStep = (d: { jobs: Record<string, Job> }, name: string) =>
      d.jobs['acceptance-parity']!.steps!.find((s) => s.name === name)!;

    const noLint = doc();
    noLint.jobs['acceptance-parity']!.steps = noLint.jobs['acceptance-parity']!.steps!.filter(
      (s) => s.name !== 'Lint the acceptance files',
    );
    expect(shardWiringProblems(noLint, keys)).toEqual([
      `acceptance parity runs steps ${PARITY_STEP_NAMES.filter((n) => n !== 'Lint the acceptance files').join(', ')}, not the pinned list`,
      'acceptance parity runs "Lint the acceptance files" 0 times, not once',
    ]);

    // A step that rewrites the records before the check would pass it by construction.
    const extraStep = doc();
    extraStep.jobs['acceptance-parity']!.steps!.splice(4, 0, {
      name: 'Refresh the records',
      run: 'pnpm -C tools/create-gco-app acceptance:inventory:write',
    });
    expect(shardWiringProblems(extraStep, keys)).toEqual([
      `acceptance parity runs steps ${[...PARITY_STEP_NAMES.slice(0, 4), 'Refresh the records', ...PARITY_STEP_NAMES.slice(4)].join(', ')}, not the pinned list`,
    ]);

    // A write appended to the install rewrites the records before the check reads them.
    const appended = doc();
    parityStep(appended, 'Install dependencies').run =
      'node ci-install.mjs --frozen-lockfile && pnpm -C tools/create-gco-app acceptance:inventory:write';
    expect(shardWiringProblems(appended, keys)).toEqual([
      'acceptance parity setup step "Install dependencies" departs from its pin',
    ]);

    // A version bump is Renovate's and stays green.
    const bumped = doc();
    parityStep(bumped, 'Checkout').uses = 'actions/checkout@v99';
    expect(shardWiringProblems(bumped, keys)).toEqual([]);

    const workflowAllow = doc() as { jobs: Record<string, Job>; env?: Record<string, unknown> };
    workflowAllow.env = { ...workflowAllow.env, [ALLOW_SKIPS_ENV]: '1' };
    expect(shardWiringProblems(workflowAllow, keys)).toEqual([
      `the workflow sets ${ALLOW_SKIPS_ENV}`,
    ]);
    const jobAllow = doc();
    jobAllow.jobs['acceptance-parity']!.env = { [ALLOW_SKIPS_ENV]: '1' };
    expect(shardWiringProblems(jobAllow, keys)).toEqual([
      `acceptance parity sets ${ALLOW_SKIPS_ENV}`,
    ]);

    // The suite's tiers allow no skip either, from the job or from the step that runs them.
    const runJobAllow = doc();
    runJobAllow.jobs['acceptance']!.env = { [ALLOW_SKIPS_ENV]: '1' };
    expect(shardWiringProblems(runJobAllow, keys)).toEqual([`acceptance sets ${ALLOW_SKIPS_ENV}`]);
    const hostedStepAllow = doc();
    const hostedRun = hostedStepAllow.jobs['acceptance-hosted']!.steps!.find((s) => s.name === HOSTED_RUN_STEP)!;
    hostedRun.env = { ...hostedRun.env, [ALLOW_SKIPS_ENV]: '1' };
    expect(shardWiringProblems(hostedStepAllow, keys)).toEqual([
      `acceptance-hosted step "${HOSTED_RUN_STEP}" sets ${ALLOW_SKIPS_ENV}`,
      'acceptance-hosted does not set its pinned run env',
    ]);
    const shardUndeclared = doc();
    const shardRun = shardUndeclared.jobs['acceptance']!.steps!.find(
      (s) => typeof s.run === 'string' && s.run.includes('test:acceptance:'),
    )!;
    shardRun.env = { ...shardRun.env, [CAPABILITIES_ENV]: 'node,pnpm,go,docker' };
    expect(shardWiringProblems(shardUndeclared, keys)).toEqual([
      `acceptance step "${String(shardRun.name)}" does not declare every capability`,
    ]);

    const narrowed = doc();
    parityStep(narrowed, PARITY_STRUCTURE_STEP).run = String(
      parityStep(narrowed, PARITY_STRUCTURE_STEP).run,
    ).replace('"${files[@]}"', 'acceptance/tests/structure-ci-');
    expect(shardWiringProblems(narrowed, keys)).toEqual([
      `acceptance parity step "${PARITY_STRUCTURE_STEP}" does not run its pinned command`,
    ]);

    const undeclared = doc();
    delete parityStep(undeclared, PARITY_STRUCTURE_STEP).env!['GCO_ACCEPTANCE_CAPS'];
    expect(shardWiringProblems(undeclared, keys)).toEqual([
      `the structure tier does not declare every capability (${ALL_CAPABILITIES.join(', ')})`,
      `acceptance parity step "${PARITY_STRUCTURE_STEP}" does not set its pinned env`,
    ]);

    const afterRed = doc();
    delete parityStep(afterRed, 'Check the acceptance inventory and scaffold list').if;
    expect(shardWiringProblems(afterRed, keys)).toEqual([
      `acceptance parity step "Check the acceptance inventory and scaffold list" does not run on ${PARITY_CHECKS_IF}`,
    ]);

    // A guard on every entry runs it once per structure entry; a structure step on the guards' flag skips the files of
    // every structure-<n> entry.
    const everyEntry = doc();
    parityStep(everyEntry, 'Lint the acceptance files').if = '${{ !cancelled() }}';
    expect(shardWiringProblems(everyEntry, keys)).toEqual([
      `acceptance parity step "Lint the acceptance files" does not run on ${PARITY_CHECKS_IF}`,
    ]);
    const wrongKind = doc();
    parityStep(wrongKind, PARITY_STRUCTURE_STEP).if = PARITY_CHECKS_IF;
    expect(shardWiringProblems(wrongKind, keys)).toEqual([
      `acceptance parity step "${PARITY_STRUCTURE_STEP}" does not run on ${PARITY_STRUCTURE_IF}`,
    ]);

    // The job on every event would run on a skip-set PR; off the planner's flag the gate cannot judge a skip.
    const unflaggedParity = doc();
    delete unflaggedParity.jobs['acceptance-parity']!.if;
    expect(shardWiringProblems(unflaggedParity, keys)).toEqual([
      'acceptance-parity does not run on its pinned condition',
    ]);
    const fixedParityMatrix = doc();
    (fixedParityMatrix.jobs['acceptance-parity']!.strategy as { matrix?: unknown }).matrix = {
      include: [{ name: 'checks', checks: true, files: '' }],
    };
    expect(shardWiringProblems(fixedParityMatrix, keys)).toEqual([
      "acceptance-parity's matrix is not the planner's",
    ]);
    const quietUpload = doc();
    (parityStep(quietUpload, PARITY_UPLOAD.name) as { with: Record<string, unknown> }).with[
      'if-no-files-found'
    ] = 'warn';
    expect(shardWiringProblems(quietUpload, keys)).toEqual([
      `acceptance parity step "${PARITY_UPLOAD.name}" departs from its pin`,
    ]);

    const tolerated = doc();
    (parityStep(tolerated, 'Collect the acceptance suite') as Record<string, unknown>)[
      'continue-on-error'
    ] = true;
    expect(shardWiringProblems(tolerated, keys)).toEqual([
      'acceptance parity step "Collect the acceptance suite" carries continue-on-error',
    ]);

    const renamed = doc();
    renamed.jobs['ci']!.name = 'Build and Test';
    expect(shardWiringProblems(renamed, keys)).toEqual(['the ci job is not named Build & Test']);

    const gateOf = (d: { jobs: Record<string, Job> }) =>
      d.jobs['ci']!.steps!.find((s) => s.name === GATE_STEP)!;

    const noTestRead = doc();
    delete gateOf(noTestRead).env!['TEST_RESULT'];
    expect(shardWiringProblems(noTestRead, keys)).toEqual([
      `Build & Test does not read ${GATE_ENV['TEST_RESULT']} into TEST_RESULT`,
    ]);

    const noParityRead = doc();
    delete gateOf(noParityRead).env!['PARITY_RESULT'];
    expect(shardWiringProblems(noParityRead, keys)).toEqual([
      `Build & Test does not read ${GATE_ENV['PARITY_RESULT']} into PARITY_RESULT`,
    ]);

    const failureForm = doc();
    gateOf(failureForm).run = String(gateOf(failureForm).run).replace(
      '[ "$SETUP_RESULT" = success ]',
      '[ "$SETUP_RESULT" != failure ]',
    );
    expect(shardWiringProblems(failureForm, keys)).toEqual([
      'the Build & Test gate step does not run the pinned comparison',
    ]);
    // A skipped shard allowed under the heavy gate too, by dropping the gate test.
    const anySkip = doc();
    gateOf(anySkip).run = String(gateOf(anySkip).run).replace(
      `skipped) { [ "$HEAVY" = false ] && [ "$HEAD_REF" != ${RELEASE_BRANCH} ]; } || problems+=("the test shards are skipped with heavy=\${HEAVY} on \${HEAD_REF}") ;;`,
      'skipped) ;;',
    );
    expect(shardWiringProblems(anySkip, keys)).toEqual([
      'the Build & Test gate step does not run the pinned comparison',
    ]);

    // The gate skipped on pull requests.
    const pushOnly = doc();
    gateOf(pushOnly).if = "github.event_name == 'push'";
    expect(shardWiringProblems(pushOnly, keys)).toEqual([
      `Build & Test step "${GATE_STEP}" carries if`,
    ]);

    // A custom shell that never runs the comparison.
    const customShell = doc();
    gateOf(customShell).shell = 'bash -c true {0}';
    expect(shardWiringProblems(customShell, keys)).toEqual([
      `Build & Test step "${GATE_STEP}" carries shell`,
    ]);

    // An early exit 0 before the comparisons.
    const earlyExit = doc();
    gateOf(earlyExit).run = `exit 0\n${String(gateOf(earlyExit).run)}`;
    expect(shardWiringProblems(earlyExit, keys)).toEqual([
      'the Build & Test gate step does not run the pinned comparison',
    ]);

    const jobIf = doc();
    jobIf.jobs['ci']!.if = "${{ always() && github.event_name == 'push' }}";
    expect(shardWiringProblems(jobIf, keys)).toEqual([
      'Build & Test does not run with always(), so a failed shard would skip it',
    ]);

    // A matrix exclude drops a shard's packages, and an include adds an unmapped one.
    const excluded = doc();
    excluded.jobs['test']!.strategy!.matrix!['exclude'] = [{ shard: 'others' }];
    expect(shardWiringProblems(excluded, keys)).toEqual([
      'the test matrix has keys shard, exclude, not only shard',
    ]);
    const included = doc();
    included.jobs['test']!.strategy!.matrix!['include'] = [{ shard: 'extra' }];
    expect(shardWiringProblems(included, keys)).toEqual([
      'the test matrix has keys shard, include, not only shard',
    ]);

    const runTestsOf = (d: { jobs: Record<string, Job> }) =>
      d.jobs['test']!.steps!.find((s) => s.name === RUN_TESTS_STEP)!;
    const pinned = `the test step does not run the pinned command over ${MAP}`;

    // The test step skipped for one shard.
    const skipped = doc();
    runTestsOf(skipped).if = "matrix.shard != 'others'";
    expect(shardWiringProblems(skipped, keys)).toEqual(['the test step carries if']);

    // A failing test command forced green.
    const forced = doc();
    runTestsOf(forced).run = String(runTestsOf(forced).run).replace(
      'run test\n',
      'run test || true\n',
    );
    expect(shardWiringProblems(forced, keys)).toEqual([pinned]);

    // The computed filter ignored for a fixed package.
    const fixed = doc();
    runTestsOf(fixed).run = String(runTestsOf(fixed).run).replace(
      '--filter "$SHARD_FILTER"',
      '--filter ./packages/i18n',
    );
    expect(shardWiringProblems(fixed, keys)).toEqual([pinned]);

    // A defaults shell that runs neither pinned step, at each level.
    const shell = { run: { shell: 'bash -c true {0}' } };
    const workflowDefaults = doc() as { jobs: Record<string, Job>; defaults?: unknown };
    workflowDefaults.defaults = shell;
    expect(shardWiringProblems(workflowDefaults, keys)).toEqual(['the workflow sets defaults']);
    for (const id of ['test', 'ci']) {
      const jobDefaults = doc();
      jobDefaults.jobs[id]!.defaults = shell;
      expect(shardWiringProblems(jobDefaults, keys)).toEqual([`job ${id} sets defaults`]);
    }

    const failFast = doc();
    delete failFast.jobs['test']!.strategy!['fail-fast'];
    expect(shardWiringProblems(failFast, keys)).toEqual([
      'the test matrix does not set fail-fast: false',
    ]);
  });
});

/**
 * The pinned gate run under `bash -e`, as the runner runs it, with `env` over the pinned variables and the runner's
 * own `GITHUB_REPOSITORY`.
 */
function runGate(env: Readonly<Record<string, string>>): { status: number | null; out: string } {
  const result = spawnSync('bash', ['-e', '-c', GATE_RUN], {
    env: { PATH: process.env['PATH'] ?? '', GITHUB_REPOSITORY: 'galanov-and-co/gco-devkit', ...env },
    encoding: 'utf8',
  });
  return { status: result.status, out: `${result.stdout}${result.stderr}` };
}

/** A ready pull request under the heavy gate whose every job succeeded and whose planner set every flag. */
const ALL_GREEN: Readonly<Record<string, string>> = {
  HEAVY: 'true',
  HEAD_REF: 'feat/x',
  DRAFT: 'false',
  PR_NUMBER: '42',
  SETUP_RESULT: 'success',
  TEST_RESULT: 'success',
  HEADLESS_RESULT: 'success',
  UI_CHECKS_RESULT: 'success',
  PARITY_RESULT: 'success',
  PLANNER_RESULT: 'success',
  RUN: 'true',
  VISUAL: 'true',
  HERMES: 'true',
  PARITY: 'true',
  ACCEPTANCE_RESULT: 'success',
  HOSTED_RESULT: 'success',
  LEDGER_RESULT: 'success',
};

describe('Build & Test — the gate script decides as the Design allows', () => {
  it('pins the variables the gate reads to the ones its env sets', () => {
    expect(Object.keys(ALL_GREEN).sort()).toEqual(Object.keys(GATE_ENV).sort());
  });

  const skipped = {
    ACCEPTANCE_RESULT: 'skipped',
    HOSTED_RESULT: 'skipped',
    LEDGER_RESULT: 'skipped',
  };
  const passes: [string, Record<string, string>][] = [
    ['every job succeeded on a ready pull request', {}],
    [
      'off the heavy gate: the test shards and every acceptance job skipped with every flag true',
      { HEAVY: 'false', TEST_RESULT: 'skipped', HEADLESS_RESULT: 'skipped', UI_CHECKS_RESULT: 'skipped', ...skipped },
    ],
    [
      'off the heavy gate on a draft: every heavy job skipped, no gh pr ready asked',
      { HEAVY: 'false', DRAFT: 'true', TEST_RESULT: 'skipped', ...skipped },
    ],
    [
      "off the heavy gate on create-gco-app's release PR: the cli.e2e shard green, acceptance skipped",
      { HEAVY: 'false', HEAD_REF: RELEASE_BRANCH, ...skipped },
    ],
    [
      'a draft that selects no acceptance: run, visual and hermes false',
      { DRAFT: 'true', RUN: 'false', VISUAL: 'false', HERMES: 'false', ...skipped },
    ],
    [
      'a ready pull request with run and visual false',
      { RUN: 'false', VISUAL: 'false', HERMES: 'false', ...skipped },
    ],
    [
      'acceptance skipped with run and hermes false, the hosted job and the ledger green',
      { RUN: 'false', HERMES: 'false', ACCEPTANCE_RESULT: 'skipped' },
    ],
    [
      'a selection without the Hermes file: acceptance and the hosted job green',
      { HERMES: 'false' },
    ],
    [
      'the hosted job skipped with visual and hermes false, acceptance green',
      { VISUAL: 'false', HERMES: 'false', HOSTED_RESULT: 'skipped' },
    ],
    [
      'a skip-set pull request: parity, run and visual false, all four jobs skipped',
      {
        PARITY: 'false',
        PARITY_RESULT: 'skipped',
        RUN: 'false',
        VISUAL: 'false',
        HERMES: 'false',
        ...skipped,
      },
    ],
  ];
  it.each(passes)('passes: %s', (_label, overrides) => {
    const { status, out } = runGate({ ...ALL_GREEN, ...overrides });
    expect(status, out).toBe(0);
  });

  const fails: [string, Record<string, string>, string][] = [
    [
      'a draft whose planner selected acceptance: the ready run must decide',
      { DRAFT: 'true', ...skipped },
      'a draft runs no acceptance; when it is ready to merge: gh pr ready 42 --repo galanov-and-co/gco-devkit',
    ],
    [
      'a draft whose planner selected the visual file alone',
      { DRAFT: 'true', RUN: 'false', VISUAL: 'true', HERMES: 'false', ...skipped },
      'a draft runs no acceptance; when it is ready to merge: gh pr ready 42 --repo galanov-and-co/gco-devkit',
    ],
    [
      'a draft whose planner selected the Hermes file alone',
      { DRAFT: 'true', RUN: 'false', VISUAL: 'false', HERMES: 'true', ...skipped },
      'a draft runs no acceptance; when it is ready to merge: gh pr ready 42 --repo galanov-and-co/gco-devkit',
    ],
    [
      'a skipped acceptance with run true on a ready pull request',
      { ACCEPTANCE_RESULT: 'skipped' },
      'acceptance is skipped with run=true',
    ],
    [
      'a skipped acceptance-hosted with only visual true on a ready pull request',
      { HERMES: 'false', HOSTED_RESULT: 'skipped' },
      'acceptance-hosted is skipped with visual=true, hermes=false',
    ],
    [
      'a skipped acceptance whose planner wrote no flag',
      { RUN: '', ACCEPTANCE_RESULT: 'skipped' },
      'acceptance is skipped with run=',
    ],
    [
      'a failed planner',
      { PLANNER_RESULT: 'failure', RUN: '', VISUAL: '', HERMES: '', ...skipped },
      'the planner is failure',
    ],
    ['a failed acceptance entry', { ACCEPTANCE_RESULT: 'failure' }, 'acceptance is failure'],
    [
      'a skipped ledger with run true on a ready pull request',
      { LEDGER_RESULT: 'skipped' },
      'the acceptance ledger is skipped with run=true, visual=true, hermes=true',
    ],
    [
      'a skipped ledger whose planner wrote no flag',
      { RUN: '', ACCEPTANCE_RESULT: 'skipped', LEDGER_RESULT: 'skipped' },
      'the acceptance ledger is skipped with run=, visual=true, hermes=true',
    ],
    [
      'a skipped ledger with only visual true: the hosted job ran, so its ledger is checked',
      {
        RUN: 'false',
        HERMES: 'false',
        ACCEPTANCE_RESULT: 'skipped',
        LEDGER_RESULT: 'skipped',
      },
      'the acceptance ledger is skipped with run=false, visual=true, hermes=false',
    ],
    ['a failed ledger check', { LEDGER_RESULT: 'failure' }, 'the acceptance ledger is failure'],
    [
      'a failed ledger check on a draft',
      { DRAFT: 'true', LEDGER_RESULT: 'failure' },
      'the acceptance ledger is failure',
    ],
    [
      'a skipped acceptance-hosted with only hermes true on a ready pull request',
      { VISUAL: 'false', HOSTED_RESULT: 'skipped' },
      'acceptance-hosted is skipped with visual=false, hermes=true',
    ],
    [
      'a skipped acceptance-hosted whose planner wrote no hermes flag',
      { VISUAL: 'false', HERMES: '', HOSTED_RESULT: 'skipped' },
      'acceptance-hosted is skipped with visual=false, hermes=',
    ],
    [
      'a failed acceptance-hosted on a draft',
      { DRAFT: 'true', HOSTED_RESULT: 'failure' },
      'acceptance-hosted is failure',
    ],
    [
      'a cancelled acceptance-hosted',
      { HOSTED_RESULT: 'cancelled' },
      'acceptance-hosted is cancelled',
    ],
    [
      'a failed acceptance on a draft',
      { DRAFT: 'true', ACCEPTANCE_RESULT: 'failure' },
      'acceptance is failure',
    ],
    ['a failed test shard', { TEST_RESULT: 'failure' }, 'the test shards are failure'],
    ["a failed run of the UI checks' tests", { UI_CHECKS_RESULT: 'failure' }, "the UI checks' tests are failure"],
    [
      "the UI checks' tests skipped under the heavy gate",
      { UI_CHECKS_RESULT: 'skipped' },
      "the UI checks' tests are skipped with heavy=true",
    ],
    [
      'a failed run of the headless components',
      { HEADLESS_RESULT: 'failure' },
      "the headless components' tests are failure",
    ],
    [
      'the headless components skipped under the heavy gate',
      { HEADLESS_RESULT: 'skipped' },
      "the headless components' tests are skipped with heavy=true",
    ],
    [
      'skipped test shards under the heavy gate',
      { TEST_RESULT: 'skipped' },
      'the test shards are skipped with heavy=true on feat/x',
    ],
    [
      'skipped test shards on a draft under the heavy gate',
      { DRAFT: 'true', TEST_RESULT: 'skipped', ...skipped },
      'the test shards are skipped with heavy=true on feat/x',
    ],
    [
      "skipped test shards on create-gco-app's release PR off the heavy gate: cli.e2e must run",
      { HEAVY: 'false', HEAD_REF: RELEASE_BRANCH, TEST_RESULT: 'skipped', ...skipped },
      `the test shards are skipped with heavy=false on ${RELEASE_BRANCH}`,
    ],
    [
      'skipped heavy jobs with a heavy value that is not false',
      { HEAVY: '', TEST_RESULT: 'skipped', ...skipped },
      'the test shards are skipped with heavy= on feat/x',
    ],
    [
      'skipped acceptance with a heavy value that is not false',
      { HEAVY: '', ...skipped },
      'acceptance is skipped with run=true',
    ],
    [
      'a failed test shard off the heavy gate',
      { HEAVY: 'false', HEAD_REF: RELEASE_BRANCH, TEST_RESULT: 'failure', ...skipped },
      'the test shards are failure',
    ],
    [
      'a failed acceptance entry off the heavy gate',
      { HEAVY: 'false', ACCEPTANCE_RESULT: 'failure' },
      'acceptance is failure',
    ],
    [
      'a skipped acceptance parity with parity true',
      { PARITY_RESULT: 'skipped' },
      'acceptance parity is skipped with parity=true',
    ],
    [
      'a skipped acceptance parity on a draft with parity true',
      { DRAFT: 'true', PARITY_RESULT: 'skipped' },
      'acceptance parity is skipped with parity=true',
    ],
    [
      'a skipped acceptance parity whose planner wrote no flag',
      { PARITY: '', PARITY_RESULT: 'skipped' },
      'acceptance parity is skipped with parity=',
    ],
    [
      'a failed acceptance parity entry',
      { PARITY_RESULT: 'failure' },
      'acceptance parity is failure',
    ],
    [
      'a cancelled setup off the heavy gate',
      { HEAVY: 'false', SETUP_RESULT: 'cancelled', TEST_RESULT: 'skipped', ...skipped },
      'setup is cancelled',
    ],
    [
      'a skipped acceptance parity with parity true off the heavy gate',
      { HEAVY: 'false', PARITY_RESULT: 'skipped', TEST_RESULT: 'skipped', ...skipped },
      'acceptance parity is skipped with parity=true',
    ],
  ];
  it.each(fails)('fails: %s', (_label, overrides, problem) => {
    const { status, out } = runGate({ ...ALL_GREEN, ...overrides });
    expect(status, out).toBe(1);
    expect(out).toContain(`::error title=Build & Test::${problem}\n`);
  });
});

describe('Build & Test — the planner and the jobs it drives', () => {
  it('negative controls: each planner break is named', async () => {
    const text = await read(CI);
    const keys = Object.keys((JSON.parse(await read(MAP)) as { shards: object }).shards);
    const doc = () => parseYamlDocument(text) as { jobs: Record<string, Job> };
    const changesOf = (d: { jobs: Record<string, Job> }) =>
      d.jobs['planner']!.steps!.find((s) => s.name === CHANGES_STEP)!;

    // A dropped need hides the job's result from the gate.
    for (const need of ['planner', 'acceptance', 'acceptance-hosted', 'acceptance-ledger']) {
      const dropped = doc();
      dropped.jobs['ci']!.needs = GATE_NEEDS.filter((n) => n !== need);
      expect(shardWiringProblems(dropped, keys)).toEqual([`Build & Test does not need ${need}`]);
    }

    const noRunRead = doc();
    delete noRunRead.jobs['ci']!.steps!.find((s) => s.name === GATE_STEP)!.env!['RUN'];
    expect(shardWiringProblems(noRunRead, keys)).toEqual([
      `Build & Test does not read ${GATE_ENV['RUN']} into RUN`,
    ]);

    // A draft gate on the planner would leave a draft's parity flag unset.
    const draftGated = doc();
    draftGated.jobs['planner']!.if = '${{ !github.event.pull_request.draft }}';
    expect(shardWiringProblems(draftGated, keys)).toEqual([
      'the planner carries an if, so some event would skip it',
    ]);

    const noActionsRead = doc();
    (noActionsRead.jobs['planner']! as { permissions?: unknown }).permissions = {
      contents: 'read',
    };
    expect(shardWiringProblems(noActionsRead, keys)).toEqual([
      'the planner does not hold exactly contents: read and actions: read',
    ]);

    // Without pipefail a failed lookup in a pipe passes the step.
    const noPipefail = doc();
    changesOf(noPipefail).run = String(changesOf(noPipefail).run).replace(
      'set -euo pipefail',
      'set -eu',
    );
    expect(shardWiringProblems(noPipefail, keys)).toEqual([
      `the planner step "${CHANGES_STEP}" runs a line off the allow-list: set -eu`,
      'the changes step does not run its pinned command',
    ]);

    const forced = doc();
    changesOf(forced).run = `${String(changesOf(forced).run).trimEnd()} || true\n`;
    expect(shardWiringProblems(forced, keys)).toEqual([
      `the planner step "${CHANGES_STEP}" runs a line off the allow-list: node tools/create-gco-app/scripts/acceptance-changes.mjs || true`,
      'the changes step does not run its pinned command',
    ]);

    const tolerated = doc();
    (changesOf(tolerated) as Record<string, unknown>)['continue-on-error'] = true;
    expect(shardWiringProblems(tolerated, keys)).toEqual([
      'the changes step carries continue-on-error',
    ]);

    // An install step, or an install inside a step, delays every acceptance entry behind the planner.
    const PLANNER_NAMES = PLANNER_STEPS.map((pin) => String(pin['name']));
    const installStep = doc();
    installStep.jobs['planner']!.steps!.splice(3, 0, { name: 'Install dependencies', run: 'pnpm install --frozen-lockfile\n' });
    expect(shardWiringProblems(installStep, keys)).toEqual([
      `the planner runs steps ${[...PLANNER_NAMES.slice(0, 3), 'Install dependencies', ...PLANNER_NAMES.slice(3)].join(', ')}, not the pinned list`,
      'the planner step "Install dependencies" runs a line off the allow-list: pnpm install --frozen-lockfile',
    ]);
    // Any line off the allow-list in a planner run is named: a package manager under any name, flags or alias, a
    // script `node` runs by name, or a call chained after an allowed one.
    for (const line of [
      'pnpm install',
      'pnpm dlx tsx --version',
      'pnpm -C tools/create-gco-app install --frozen-lockfile',
      'npx tsx --version',
      'corepack enable',
      'pnpx tsx --version',
      'yarnpkg add tsx',
      'node --run x',
      'node tools/create-gco-app/scripts/acceptance-shards.mjs run; pnpm install',
      'echo "$(pnpm install)"',
    ]) {
      const inPack = doc();
      const pack = inPack.jobs['planner']!.steps!.find((s) => s.name === 'Pack the acceptance matrix')!;
      pack.run = `${line}\n${String(pack.run)}`;
      expect(shardWiringProblems(inPack, keys), line).toEqual([
        `the planner step "Pack the acceptance matrix" runs a line off the allow-list: ${line}`,
      ]);
    }
    // pnpm/action-setup installs when asked to, with no `run` at all.
    const runInstall = doc();
    (runInstall.jobs['planner']!.steps!.find((s) => s.name === 'Setup pnpm')! as Record<string, unknown>)['with'] = { run_install: true };
    expect(shardWiringProblems(runInstall, keys)).toEqual(['the planner step "Setup pnpm" is not its pinned action and inputs']);
    // A version Renovate moves is no change of the pin.
    const bumped = doc();
    const setupNode = bumped.jobs['planner']!.steps!.find((s) => s.name === 'Setup Node.js')! as Record<string, unknown>;
    setupNode['uses'] = 'actions/setup-node@v99';
    setupNode['with'] = { 'node-version': '99.0.0' };
    expect(shardWiringProblems(bumped, keys)).toEqual([]);
    // What runs the pinned lines is pinned too: the shell, the step and job env, the job's and the workflow's defaults.
    const packOf = (d: { jobs: Record<string, Job> }) =>
      d.jobs['planner']!.steps!.find((s) => s.name === PACK_STEP)! as Record<string, unknown>;
    const packShell = doc();
    packOf(packShell)['shell'] = 'npx --yes zx {0}';
    expect(shardWiringProblems(packShell, keys)).toEqual(['the pack step carries shell']);
    const changesShell = doc();
    (changesOf(changesShell) as Record<string, unknown>)['shell'] = 'npx --yes zx {0}';
    expect(shardWiringProblems(changesShell, keys)).toEqual(['the changes step carries shell']);
    const packNodeOptions = doc();
    packOf(packNodeOptions)['env'] = { ...PACK_ENV, NODE_OPTIONS: '--import=./tools/create-gco-app/scripts/setup.mjs' };
    expect(shardWiringProblems(packNodeOptions, keys)).toEqual([
      'the pack step does not set exactly SELECTED from the changes step',
    ]);
    const packId = doc();
    packOf(packId)['id'] = 'packed';
    expect(shardWiringProblems(packId, keys)).toEqual(['the pack step is not id pack']);
    const jobNodeOptions = doc();
    jobNodeOptions.jobs['planner']!.env = { NODE_OPTIONS: '--import=./x.mjs' };
    expect(shardWiringProblems(jobNodeOptions, keys)).toEqual(['the planner job carries env']);
    const jobDefaults = doc();
    jobDefaults.jobs['planner']!.defaults = { run: { shell: 'npx --yes zx {0}' } };
    expect(shardWiringProblems(jobDefaults, keys)).toEqual(['job planner sets defaults']);
    const workflowNodeOptions = doc() as unknown as { env: Record<string, unknown>; jobs: Record<string, Job> };
    workflowNodeOptions.env['NODE_OPTIONS'] = '--import=./x.mjs';
    expect(shardWiringProblems(workflowNodeOptions, keys)).toEqual(['the workflow env sets NODE_OPTIONS']);

    const fixedOutput = doc();
    (fixedOutput.jobs['planner']! as { outputs?: Record<string, string> }).outputs!['run'] = 'true';
    expect(shardWiringProblems(fixedOutput, keys)).toEqual([
      'the planner does not output its flags and matrices from its steps',
    ]);

    // The hosted job runs when either flag is set, out of draft.
    for (const condition of [
      "${{ github.event_name == 'pull_request' && !github.event.pull_request.draft }}",
      "${{ github.event_name == 'pull_request' && !github.event.pull_request.draft && needs.planner.outputs.visual == 'true' }}",
      "${{ github.event_name == 'pull_request' && !github.event.pull_request.draft && needs.planner.outputs.hermes == 'true' }}",
      "${{ needs.planner.outputs.visual == 'true' || needs.planner.outputs.hermes == 'true' }}",
    ]) {
      const wrongIf = doc();
      wrongIf.jobs['acceptance-hosted']!.if = condition;
      expect(shardWiringProblems(wrongIf, keys)).toEqual(['acceptance-hosted does not run on its pinned condition']);
    }

    // Each break of the one invocation or of the per-file check is named.
    const hostedStep = (d: { jobs: Record<string, Job> }, name: string) =>
      d.jobs['acceptance-hosted']!.steps!.find((s) => s.name === name)!;
    const droppedHermes = doc();
    hostedStep(droppedHermes, HOSTED_RUN_STEP).run = HOSTED_RUN.replace(/^.*run-mobile-hermes-export.*\n/m, '');
    expect(shardWiringProblems(droppedHermes, keys)).toEqual(['acceptance-hosted does not run its pinned command']);
    const swallowed = doc();
    (hostedStep(swallowed, HOSTED_RUN_STEP) as Record<string, unknown>)['continue-on-error'] = true;
    expect(shardWiringProblems(swallowed, keys)).toEqual([
      'the hosted run step carries more than its name, env and run',
    ]);
    const noCheck = doc();
    noCheck.jobs['acceptance-hosted']!.steps = noCheck.jobs['acceptance-hosted']!.steps!.filter(
      (s) => s.name !== HOSTED_CHECK_STEP,
    );
    expect(shardWiringProblems(noCheck, keys)).toEqual([
      `acceptance-hosted step "${HOSTED_CHECK_STEP}" departs from its pin`,
    ]);
    const softCheck = doc();
    hostedStep(softCheck, HOSTED_CHECK_STEP).run = `${HOSTED_CHECK.run.trim()} || true\n`;
    expect(shardWiringProblems(softCheck, keys)).toEqual([
      `acceptance-hosted step "${HOSTED_CHECK_STEP}" departs from its pin`,
    ]);
    const checkFirst = doc();
    const hostedSteps = checkFirst.jobs['acceptance-hosted']!.steps!;
    const [check] = hostedSteps.splice(hostedSteps.findIndex((s) => s.name === HOSTED_CHECK_STEP), 1);
    hostedSteps.splice(hostedSteps.findIndex((s) => s.name === HOSTED_RUN_STEP), 0, check!);
    expect(shardWiringProblems(checkFirst, keys)).toEqual(['acceptance-hosted checks the files before it runs them']);
    for (const name of HOSTED_VISUAL_ONLY_STEPS) {
      const unconditional = doc();
      delete hostedStep(unconditional, name).if;
      expect(shardWiringProblems(unconditional, keys)).toEqual([
        `acceptance-hosted step "${name}" does not run on the visual flag`,
      ]);
    }

    // A billed job waits for the fleet: dropping `setup` or `test` from its needs is named.
    for (const id of HOSTED_ACCEPTANCE_JOBS) {
      for (const need of ['setup', 'test']) {
        const noFleetWait = doc();
        noFleetWait.jobs[id]!.needs = HOSTED_ACCEPTANCE_NEEDS.filter((n) => n !== need);
        expect(shardWiringProblems(noFleetWait, keys)).toEqual([
          `${id} does not need exactly the planner, setup and test`,
        ]);
      }
    }

    // The fleet's acceptance job does not wait for them.
    const fleetWaits = doc();
    fleetWaits.jobs['acceptance']!.needs = HOSTED_ACCEPTANCE_NEEDS;
    expect(shardWiringProblems(fleetWaits, keys)).toEqual([
      'acceptance does not need the planner alone',
    ]);

    // Its run step declares every capability, as each suite run does.
    const hostedCaps = doc();
    hostedCaps.jobs['acceptance-hosted']!.steps!.find((s) => s.name === HOSTED_RUN_STEP)!.env![CAPABILITIES_ENV] =
      'node,pnpm';
    expect(shardWiringProblems(hostedCaps, keys)).toEqual([
      `acceptance-hosted step "${HOSTED_RUN_STEP}" does not declare every capability`,
      'acceptance-hosted does not set its pinned run env',
    ]);
    const drafts = doc();
    drafts.jobs['acceptance']!.if = "${{ needs.planner.outputs.run == 'true' }}";
    expect(shardWiringProblems(drafts, keys)).toEqual([
      'acceptance does not run on its pinned condition',
    ]);

    const fixedMatrix = doc();
    (fixedMatrix.jobs['acceptance']!.strategy as { matrix?: unknown }).matrix = {
      include: [
        { name: 'shared-1', lane: 'shared', files: 'acceptance/tests/a.acceptance.test.ts' },
      ],
    };
    expect(shardWiringProblems(fixedMatrix, keys)).toEqual([
      "acceptance's matrix is not the planner's",
    ]);

    // The ledger job: its needs, its condition and its pinned steps.
    const ledgerOf = (d: { jobs: Record<string, Job> }) => d.jobs['acceptance-ledger']!;
    const noVisualNeed = doc();
    ledgerOf(noVisualNeed).needs = ['planner', 'acceptance'];
    expect(shardWiringProblems(noVisualNeed, keys)).toEqual([
      'acceptance-ledger does not need the planner and the three acceptance jobs',
    ]);
    const greenOnly = doc();
    ledgerOf(greenOnly).if = String(ledgerOf(greenOnly).if).replace('!cancelled() && ', '');
    expect(shardWiringProblems(greenOnly, keys)).toEqual([
      'acceptance-ledger does not run on its pinned condition',
    ]);
    const parityLedgers = doc();
    const checkStep = ledgerOf(parityLedgers).steps!.find((st) => st.name === LEDGER_CHECK.name)!;
    checkStep.run = String(checkStep.run).replace(
      '"${RUNNER_TEMP}"/acceptance-run/ledger-private-*.json',
      '"${RUNNER_TEMP}"/acceptance-run/ledger-*.json',
    );
    expect(shardWiringProblems(parityLedgers, keys)).toEqual([
      'acceptance-ledger step 2 of the last four is not "Check the union of the ledgers" as pinned',
    ]);
    const alwaysFull = doc();
    const recordStep = ledgerOf(alwaysFull).steps!.find((st) => st.name === LEDGER_RECORD.name)!;
    recordStep.run = String(recordStep.run).replace('acceptance-${kind}-', 'acceptance-full-');
    expect(shardWiringProblems(alwaysFull, keys)).toEqual([
      'acceptance-ledger step 3 of the last four is not "Record what the run covered" as pinned',
    ]);
    const quietRecord = doc();
    const uploadStep = ledgerOf(quietRecord).steps!.at(-1)! as { with?: Record<string, unknown> };
    uploadStep.with!['if-no-files-found'] = 'warn';
    expect(shardWiringProblems(quietRecord, keys)).toEqual([
      'acceptance-ledger step 4 of the last four is not "Upload the record" as pinned',
    ]);

    const noPlannerTimeout = doc();
    delete noPlannerTimeout.jobs['planner']!['timeout-minutes'];
    expect(shardWiringProblems(noPlannerTimeout, keys)).toEqual([
      'job planner sets no timeout-minutes',
    ]);
  });
});

const NIGHTLY = '.github/workflows/devkit-acceptance-nightly.yml';
/**
 * The nightly's test and suite jobs, each `devkit-ci.yml`'s job but for this condition and, for the test and hosted
 * ones, `needs`: the nightly's `test` waits for the planner's decision, and its hosted job has no `setup` to wait for,
 * so those need its planner alone.
 */
const NIGHTLY_IFS: Readonly<Record<string, string>> = {
  test: "${{ needs.planner.outputs.run == 'true' }}",
  acceptance: "${{ needs.planner.outputs.run == 'true' }}",
  'acceptance-hosted': "${{ needs.planner.outputs.visual == 'true' || needs.planner.outputs.hermes == 'true' }}",
  'acceptance-ledger':
    "${{ !cancelled() && (needs.planner.outputs.run == 'true' || needs.planner.outputs.visual == 'true' || needs.planner.outputs.hermes == 'true') }}",
};
/** The nightly jobs whose `needs` departs from devkit-ci.yml's: each needs the nightly's planner alone. */
const NIGHTLY_PLANNER_ONLY = ['test', 'acceptance-hosted'];
const NIGHTLY_PLANNER_OUTPUTS = {
  run: '${{ steps.changes.outputs.run }}',
  visual: '${{ steps.changes.outputs.visual }}',
  hermes: '${{ steps.changes.outputs.hermes }}',
  selected: '${{ steps.changes.outputs.selected }}',
  matrix: '${{ steps.pack.outputs.matrix }}',
};
const NIGHTLY_CHANGES_STEP = 'Decide whether the night needs a full run';
/** The nightly's planner: devkit-ci.yml's steps but a full checkout and its own changes step. */
const NIGHTLY_PLANNER: PlannerPins = {
  steps: PLANNER_STEPS.map((pin) =>
    pin['name'] === 'Checkout' ? { name: 'Checkout', uses: 'actions/checkout' } : pin['name'] === CHANGES_STEP ? { name: NIGHTLY_CHANGES_STEP } : pin,
  ),
  changesStep: NIGHTLY_CHANGES_STEP,
  ownKeys: ['if'],
  job: "the nightly's planner",
  changes: "the nightly's changes step",
  pack: "the nightly's pack step",
};

/** Every way the nightly departs from its pins, `ci` being devkit-ci.yml's parsed document. */
function nightlyProblems(nightly: unknown, ci: unknown): string[] {
  const doc = nightly as { on?: object; permissions?: unknown; jobs?: Record<string, Job> };
  const problems: string[] = [];
  const triggers = Object.keys(doc.on ?? {}).sort();
  if (triggers.join(',') !== 'schedule,workflow_dispatch')
    problems.push(`the nightly triggers on ${triggers.join(', ')}, not a schedule and workflow_dispatch`);
  const schedule = (doc.on as { schedule?: unknown } | undefined)?.schedule;
  if (!Array.isArray(schedule) || schedule.length !== 1)
    problems.push('the nightly does not hold exactly one cron');
  if (canonical(doc.permissions) !== canonical({ contents: 'read' }))
    problems.push('the nightly does not grant contents: read alone');
  const jobs = jobsOf(nightly);
  const ids = Object.keys(jobs).sort();
  if (
    ids.join(',') !==
    ['acceptance', 'acceptance-hosted', 'acceptance-ledger', 'planner', 'test'].join(',')
  )
    problems.push(`the nightly's jobs are ${ids.join(', ')}`);
  const planner = jobs['planner'];
  if (planner?.if !== undefined) problems.push("the nightly's planner carries an if");
  if (canonical(planner?.permissions) !== canonical(PLANNER_PERMISSIONS))
    problems.push("the nightly's planner does not hold exactly contents: read and actions: read");
  if (canonical(planner?.outputs) !== canonical(NIGHTLY_PLANNER_OUTPUTS))
    problems.push("the nightly's planner does not output run, visual, hermes, selected and matrix from its steps");
  if (planner !== undefined) problems.push(...plannerJobProblems(planner, NIGHTLY_PLANNER));
  for (const key of Object.keys((nightly as { env?: object }).env ?? {}))
    if (!WORKFLOW_ENV_KEYS.includes(key)) problems.push(`the nightly's workflow env sets ${key}`);
  if ((nightly as { defaults?: unknown }).defaults !== undefined) problems.push('the nightly sets defaults');
  const changes = (planner?.steps ?? []).filter((st) => st.name === NIGHTLY_CHANGES_STEP);
  if (changes.length !== 1 || changes[0]!.run !== CHANGES_RUN)
    problems.push("the nightly's changes step does not run its pinned command once");
  else if (canonical(changes[0]!.env) !== canonical({ GH_TOKEN: '${{ github.token }}' }))
    problems.push("the nightly's changes step does not set GH_TOKEN alone");
  const ciJobs = jobsOf(ci);
  for (const [id, condition] of Object.entries(NIGHTLY_IFS)) {
    const job = jobs[id];
    if (job === undefined) continue;
    if (job.if !== condition)
      problems.push(`the nightly's ${id} does not run on its pinned condition`);
    const plannerOnly = NIGHTLY_PLANNER_ONLY.includes(id);
    if (plannerOnly && job.needs !== 'planner')
      problems.push(`the nightly's ${id} does not need the planner alone`);
    // The test job's shard list is a literal here and devkit-ci.yml's heavy branch there: the nightly runs every shard.
    const shardsOf = (j: Job | undefined) => j?.strategy?.matrix?.shard;
    if (id === 'test') {
      const listed = shardsOf(job);
      if (!Array.isArray(listed) || shardsOf(ciJobs[id]) !== testMatrix(listed.map(String)))
        problems.push("the nightly's test shards are not devkit-ci.yml's heavy shard list");
    }
    const withoutIf = (j: Job | undefined) =>
      Object.fromEntries(
        Object.entries(j ?? {})
          .filter(([key]) => key !== 'if' && !(plannerOnly && key === 'needs'))
          .map(([key, value]) =>
            id === 'test' && key === 'strategy'
              ? [key, { ...(value as object), matrix: { ...(j?.strategy?.matrix ?? {}), shard: null } }]
              : [key, value],
          ),
      );
    if (canonical(withoutIf(job)) !== canonical(withoutIf(ciJobs[id])))
      problems.push(`the nightly's ${id} departs from devkit-ci.yml's beyond its condition`);
  }
  return problems;
}

describe('the hosted job runs the files its flags select', () => {
  const VISUAL_PATH = 'acceptance/tests/run-website-visual.acceptance.test.ts';
  const HERMES_PATH = 'acceptance/tests/run-mobile-hermes-export.acceptance.test.ts';

  /** Runs the pinned step under bash -e, as Actions does, with a `pnpm` that prints its arguments and exits `pnpmExit`. */
  function runStep(visual: string, hermes: string, pnpmExit = 0) {
    const bin = mkdtempSync(path.join(tmpdir(), 'hosted-run-'));
    try {
      writeFileSync(path.join(bin, 'pnpm'), `#!/bin/sh\necho "pnpm $*"\nexit ${String(pnpmExit)}\n`, { mode: 0o755 });
      const result = spawnSync('bash', ['-e', '-c', HOSTED_RUN], {
        encoding: 'utf8',
        env: { PATH: `${bin}:${process.env['PATH'] ?? ''}`, VISUAL: visual, HERMES: hermes },
      });
      return { status: result.status, stdout: result.stdout };
    } finally {
      rmSync(bin, { recursive: true, force: true });
    }
  }
  const command = (...files: string[]) =>
    `pnpm -C tools/create-gco-app test:acceptance:shared ${files.join(' ')}\n`;

  it.each([
    ['both flags', 'true', 'true', [VISUAL_PATH, HERMES_PATH]],
    ['visual alone', 'true', 'false', [VISUAL_PATH]],
    ['hermes alone', 'false', 'true', [HERMES_PATH]],
  ])('%s: one invocation over exactly those files', (_name, visual, hermes, files) => {
    expect(runStep(visual, hermes)).toEqual({ status: 0, stdout: command(...files) });
  });

  it.each([
    ['both flags false', 'false', 'false'],
    ['flags the planner never wrote', '', ''],
  ])('%s: fails without running the whole lane', (_name, visual, hermes) => {
    const { status, stdout } = runStep(visual, hermes);
    expect(status).toBe(1);
    expect(stdout).not.toContain('pnpm -C');
  });

  it("keeps vitest's failure", () => {
    expect(runStep('true', 'true', 7).status).toBe(7);
  });
});

describe('the acceptance nightly', () => {
  it("runs on one cron and on dispatch, with its planner and devkit-ci.yml's suite jobs", async () => {
    expect(
      nightlyProblems(parseYamlDocument(await read(NIGHTLY)), parseYamlDocument(await read(CI))),
    ).toEqual([]);
  });

  it('negative controls: each break is named', async () => {
    const ci = parseYamlDocument(await read(CI));
    const text = await read(NIGHTLY);
    const doc = () =>
      parseYamlDocument(text) as { on: Record<string, unknown>; jobs: Record<string, Job> };

    const onPullRequests = doc();
    onPullRequests.on['pull_request'] = null;
    expect(nightlyProblems(onPullRequests, ci)).toEqual([
      'the nightly triggers on pull_request, schedule, workflow_dispatch, not a schedule and workflow_dispatch',
    ]);
    // The schedule gone: main goes unproved until someone dispatches.
    const unscheduled = doc();
    delete unscheduled.on['schedule'];
    expect(nightlyProblems(unscheduled, ci)).toEqual([
      'the nightly triggers on workflow_dispatch, not a schedule and workflow_dispatch',
      'the nightly does not hold exactly one cron',
    ]);
    // A second cron: two full runs a night when main moved between them.
    const twice = doc();
    twice.on['schedule'] = [{ cron: '17 19 * * *' }, { cron: '17 7 * * *' }];
    expect(nightlyProblems(twice, ci)).toEqual(['the nightly does not hold exactly one cron']);
    // A shard dropped from the nightly's list leaves its packages untested on every full run.
    const fewerShards = doc();
    (fewerShards.jobs['test']!.strategy!.matrix!.shard as string[]).pop();
    expect(nightlyProblems(fewerShards, ci)).toEqual([
      "the nightly's test shards are not devkit-ci.yml's heavy shard list",
    ]);

    const noActionsRead = doc();
    noActionsRead.jobs['planner']!.permissions = { contents: 'read' };
    expect(nightlyProblems(noActionsRead, ci)).toEqual([
      "the nightly's planner does not hold exactly contents: read and actions: read",
    ]);

    const tolerated = doc();
    const changes = tolerated.jobs['planner']!.steps!.find(
      (st) => st.name === NIGHTLY_CHANGES_STEP,
    )!;
    changes.run = `${String(changes.run).trimEnd()} || true\n`;
    expect(nightlyProblems(tolerated, ci)).toEqual([
      `the nightly's planner step "${NIGHTLY_CHANGES_STEP}" runs a line off the allow-list: node tools/create-gco-app/scripts/acceptance-changes.mjs || true`,
      "the nightly's changes step does not run its pinned command once",
    ]);

    // A drift in one copy: the nightly's shards stop declaring every capability.
    const drifted = doc();
    const run = drifted.jobs['acceptance']!.steps!.find(
      (st) => st.name === "Run the entry's files",
    )!;
    run.env!['GCO_ACCEPTANCE_CAPS'] = 'node,pnpm';
    expect(nightlyProblems(drifted, ci)).toEqual([
      "the nightly's acceptance departs from devkit-ci.yml's beyond its condition",
    ]);

    const always = doc();
    always.jobs['acceptance-hosted']!.if = '${{ always() }}';
    expect(nightlyProblems(always, ci)).toEqual([
      "the nightly's acceptance-hosted does not run on its pinned condition",
    ]);

    // The nightly has no `setup` or `test`, so a hosted job copying devkit-ci.yml's needs could never start.
    const copiedNeeds = doc();
    copiedNeeds.jobs['acceptance-hosted']!.needs = HOSTED_ACCEPTANCE_NEEDS;
    expect(nightlyProblems(copiedNeeds, ci)).toEqual([
      "the nightly's acceptance-hosted does not need the planner alone",
    ]);

    const extra = doc();
    extra.jobs['acceptance-parity'] = {};
    expect(nightlyProblems(extra, ci)).toEqual([
      "the nightly's jobs are acceptance, acceptance-hosted, acceptance-ledger, acceptance-parity, planner, test",
    ]);

    // The nightly's test shards: devkit-ci.yml's job, on the planner's decision alone.
    const noShards = doc();
    delete noShards.jobs['test'];
    expect(nightlyProblems(noShards, ci)).toEqual([
      "the nightly's jobs are acceptance, acceptance-hosted, acceptance-ledger, planner",
    ]);
    const everyNight = doc();
    delete everyNight.jobs['test']!.if;
    expect(nightlyProblems(everyNight, ci)).toEqual([
      "the nightly's test does not run on its pinned condition",
    ]);
    const unplanned = doc();
    delete unplanned.jobs['test']!.needs;
    expect(nightlyProblems(unplanned, ci)).toEqual([
      "the nightly's test does not need the planner alone",
    ]);
    const tolerantShard = doc();
    tolerantShard.jobs['test']!.steps!.find((st) => st.name === RUN_TESTS_STEP)!.run = `${RUN_TESTS_RUN}|| true\n`;
    expect(nightlyProblems(tolerantShard, ci)).toEqual([
      "the nightly's test departs from devkit-ci.yml's beyond its condition",
    ]);

    // The nightly's planner takes devkit-ci.yml's planner pins: its steps, their run lines and keys, and the job's keys.
    const nightlyNames = NIGHTLY_PLANNER.steps.map((pin) => String(pin['name']));
    const installStep = doc();
    installStep.jobs['planner']!.steps!.splice(3, 0, { name: 'Install', run: 'pnpm install --frozen-lockfile\n' });
    expect(nightlyProblems(installStep, ci)).toEqual([
      `the nightly's planner runs steps ${[...nightlyNames.slice(0, 3), 'Install', ...nightlyNames.slice(3)].join(', ')}, not the pinned list`,
      `the nightly's planner step "Install" runs a line off the allow-list: pnpm install --frozen-lockfile`,
    ]);
    const changesShell = doc();
    (changesShell.jobs['planner']!.steps!.find((st) => st.name === NIGHTLY_CHANGES_STEP)! as Record<string, unknown>)['shell'] =
      'npx --yes zx {0}';
    expect(nightlyProblems(changesShell, ci)).toEqual(["the nightly's changes step carries shell"]);
    const packLine = doc();
    const pack = packLine.jobs['planner']!.steps!.find((st) => st.name === PACK_STEP)!;
    pack.run = `npx tsx --version\n${String(pack.run)}`;
    expect(nightlyProblems(packLine, ci)).toEqual([
      `the nightly's planner step "${PACK_STEP}" runs a line off the allow-list: npx tsx --version`,
    ]);
    const packShell = doc();
    (packShell.jobs['planner']!.steps!.find((st) => st.name === PACK_STEP)! as Record<string, unknown>)['shell'] = 'npx --yes zx {0}';
    expect(nightlyProblems(packShell, ci)).toEqual(["the nightly's pack step carries shell"]);
    const runInstall = doc();
    (runInstall.jobs['planner']!.steps!.find((st) => st.name === 'Setup pnpm')! as Record<string, unknown>)['with'] = { run_install: true };
    expect(nightlyProblems(runInstall, ci)).toEqual([
      `the nightly's planner step "Setup pnpm" is not its pinned action and inputs`,
    ]);
    const jobEnv = doc();
    jobEnv.jobs['planner']!.env = { NODE_OPTIONS: '--import=./x.mjs' };
    expect(nightlyProblems(jobEnv, ci)).toEqual(["the nightly's planner job carries env"]);
    const jobDefaults = doc();
    jobDefaults.jobs['planner']!.defaults = { run: { shell: 'npx --yes zx {0}' } };
    expect(nightlyProblems(jobDefaults, ci)).toEqual(["the nightly's planner job carries defaults"]);
    const workflowEnv = doc() as unknown as { env: Record<string, unknown> };
    workflowEnv.env['NODE_OPTIONS'] = '--import=./x.mjs';
    expect(nightlyProblems(workflowEnv, ci)).toEqual(["the nightly's workflow env sets NODE_OPTIONS"]);
    const workflowDefaults = doc() as unknown as Record<string, unknown>;
    workflowDefaults['defaults'] = { run: { shell: 'npx --yes zx {0}' } };
    expect(nightlyProblems(workflowDefaults, ci)).toEqual(['the nightly sets defaults']);
  });
});

/** The map's own entry reader, so this file and `ci-test-shards.mjs` never read a `<dir>:<file>` entry two ways. */
async function entryParser(): Promise<
  (entry: string) => { dir: string; file?: string; part?: number; of?: number }
> {
  const module = (await import(
    pathToFileURL(path.join(DEVKIT_ROOT, 'ci-test-shards.mjs')).href
  )) as {
    parseEntry: (entry: string) => { dir: string; file?: string; part?: number; of?: number };
  };
  return module.parseEntry;
}

/** The variables the "Run tests" step exports, each from the `ci-test-shards.mjs` subcommand it calls. */
const SHARD_VARIABLES = {
  GCO_VITEST_SHARD: 'vitest-shard',
  GCO_VITEST_FILE: 'vitest-file',
  GCO_VITEST_EXCLUDE: 'vitest-exclude',
} as const;

/** The three variables for `shard`, printed by the CLI the step runs, so the case covers its dispatch too. */
function shardVariables(shard: string): Record<string, string> {
  const vars: Record<string, string> = {};
  for (const [name, command] of Object.entries(SHARD_VARIABLES)) {
    vars[name] = execFileSync(process.execPath, ['ci-test-shards.mjs', command, shard], {
      cwd: DEVKIT_ROOT,
      encoding: 'utf8',
    }).trim();
  }
  return vars;
}

/**
 * The `project|file` list `dir`'s test script selects under `vars` (every variable set or unset, so the CI
 * shard's own values never leak in): the script with its leading `vitest run` replaced by `vitest list --filesOnly`.
 */
function listFiles(
  dir: string,
  script: string,
  vars: Record<string, string> | undefined,
): string[] {
  if (!script.startsWith('vitest run '))
    throw new Error(`${dir}'s test script does not start with "vitest run ": ${script}`);
  const env: NodeJS.ProcessEnv = { ...process.env };
  // The parent vitest's own worker variables would make the child think it runs inside a vitest worker.
  for (const name of Object.keys(env)) if (name.startsWith('VITEST')) delete env[name];
  for (const name of Object.keys(SHARD_VARIABLES)) {
    if (vars === undefined) delete env[name];
    else env[name] = vars[name];
  }
  const cwd = path.join(DEVKIT_ROOT, dir);
  env['PATH'] = `${path.join(cwd, 'node_modules', '.bin')}${path.delimiter}${env['PATH'] ?? ''}`;
  const result = spawnSync(
    'sh',
    ['-c', `vitest list --filesOnly ${script.slice('vitest run '.length)}`],
    {
      cwd,
      env,
      encoding: 'utf8',
    },
  );
  if (result.status !== 0)
    throw new Error(`vitest list in ${dir} exited ${String(result.status)}:\n${result.stderr}`);
  return result.stdout
    .split('\n')
    .map((line) => /^\[([\w-]+)\] (\S+)$/.exec(line.trim()))
    .filter((m): m is RegExpExecArray => m !== null)
    .map((m) => `${m[1]}|${m[2]}`);
}

describe('a <dir>:<file> shard runs its file alone and every other shard of its dir leaves it out', () => {
  it('the per-shard vitest list divides the package with the file in exactly one shard', async () => {
    const shards = (JSON.parse(await read(MAP)) as { shards: Record<string, string[]> }).shards;
    const parseEntry = await entryParser();
    const singles = Object.entries(shards).flatMap(([name, entries]) =>
      entries
        .map(parseEntry)
        .flatMap(({ dir, file }) => (file === undefined ? [] : [{ name, dir, file }])),
    );
    // Non-vacuity: the entry the shard map exists for.
    expect(singles).toContainEqual({
      name: 'create-gco-app-cli-e2e',
      dir: 'tools/create-gco-app',
      file: 'src/cli.e2e.test.ts',
    });
    for (const { name, dir, file } of singles) {
      const pkg = JSON.parse(await read(path.join(dir, 'package.json'))) as {
        scripts: Record<string, string>;
      };
      const script = pkg.scripts['test']!;
      const all = listFiles(dir, script, undefined);
      const isFile = (id: string) => id.endsWith(`|${file}`);
      expect(all.filter(isFile), `${dir} with no variable set lists ${file} once`).toHaveLength(1);
      expect(new Set(all).size, `${dir} with no variable set lists no file twice`).toBe(all.length);

      expect(listFiles(dir, script, shardVariables(name)), `shard ${name}`).toEqual(
        all.filter(isFile),
      );

      const others = Object.entries(shards)
        .filter(
          ([other, entries]) => other !== name && entries.some((e) => parseEntry(e).dir === dir),
        )
        .map(([other]) => other);
      expect(others.length, `${dir} has another shard`).toBeGreaterThan(0);
      const union = new Set<string>();
      for (const other of others) {
        const listed = listFiles(dir, script, shardVariables(other));
        expect(listed.filter(isFile), `shard ${other} lists ${file}`).toEqual([]);
        expect(new Set(listed).size, `shard ${other} lists no file twice`).toBe(listed.length);
        for (const id of listed) union.add(id);
      }
      expect([...all.filter(isFile), ...union].sort()).toEqual([...all].sort());
    }
  }, 180_000);
});
