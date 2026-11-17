/**
 * UNIT — devkit's `Build & Test` runs every shard of ci-test-shards.json, and fails
 * when setup or any shard fails (gco-devkit#1149).
 *
 * The root `ci-test-shards.mjs check` holds the map to the workspace: each package with
 * a test script is in exactly one shard. This file holds the workflow to the map: the
 * `test` job's matrix is exactly the map's shard keys, with no `include` or `exclude`, the
 * shard step runs the pinned command that selects its packages from the map, and the `ci`
 * job, the one named `Build & Test`, needs `setup`, `test` and `acceptance-parity`, runs
 * whatever they returned and fails unless all three succeeded. No `defaults` reach the pinned steps. A shard key
 * missing from the matrix would drop its packages' tests without a red anywhere.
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
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';

import { ALL_CAPABILITIES, ALLOW_SKIPS_ENV, CAPABILITIES_ENV } from '../harness/capabilities.js';
import { parseYamlDocument, workflowFiles } from '../harness/continue-on-error.js';
import { DEVKIT_ROOT } from '../harness/devkit-root.js';

const CI = '.github/workflows/devkit-ci.yml';
const MAP = 'ci-test-shards.json';
const GATE_STEP = 'Require setup, every test shard and acceptance parity to succeed';
/** The gate's `run`, pinned whole: any edit to it, such as an early `exit 0` or `= failure`, is a contract change. */
const GATE_RUN = [
  'echo "setup: ${SETUP_RESULT}; test shards: ${TEST_RESULT}; acceptance parity: ${PARITY_RESULT}"',
  'if [ "$SETUP_RESULT" != success ] || [ "$TEST_RESULT" != success ] || [ "$PARITY_RESULT" != success ]; then',
  '  echo "::error title=Build & Test::setup is ${SETUP_RESULT}, the test shards are ${TEST_RESULT} and acceptance parity is ${PARITY_RESULT}; all must be success"',
  '  exit 1',
  'fi',
  '',
].join('\n');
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
 * or a dropped capability declaration each lets a parity break through. `if: !cancelled()` runs every
 * guard after an earlier one went red, so one run names every break.
 */
const PARITY_IF = '${{ !cancelled() }}';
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
const PARITY_STEPS: readonly { name: string; run: string; env?: Record<string, string> }[] = [
  {
    name: 'Collect the acceptance suite',
    run: 'pnpm -C tools/create-gco-app test:acceptance:collect',
  },
  {
    // Its behaviour per event is executed in devkit-parity-base.unit.test.ts (gco-devkit#1230).
    name: PARITY_BASE_STEP,
    run: PARITY_BASE_RUN,
    env: {
      EVENT_NAME: '${{ github.event_name }}',
      PUSH_BEFORE: '${{ github.event.before }}',
    },
  },
  {
    name: 'Check the acceptance inventory and scaffold list',
    run: 'pnpm -C tools/create-gco-app acceptance:inventory:check --base refs/parity/base',
  },
  { name: 'Lint the acceptance files', run: 'pnpm -C tools/create-gco-app exec eslint acceptance' },
  {
    name: 'Run the structure tier',
    run: 'pnpm -C tools/create-gco-app exec vitest run --config vitest.acceptance.config.ts acceptance/tests/structure-',
    // Every capability declared: the skip check allows no skip, and an absent Docker throws in its gate.
    env: {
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
];
/** What the pinned guard commands run: `tools/create-gco-app/package.json`'s script bodies. */
const PARITY_SCRIPTS: Readonly<Record<string, string>> = {
  'test:acceptance:collect':
    'GCO_ACCEPTANCE_LANE= GCO_SKIP_SHARED_SCAFFOLDS=1 vitest list --config vitest.acceptance.config.ts',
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
  env?: Record<string, unknown>;
  needs?: unknown;
  if?: unknown;
  'timeout-minutes'?: unknown;
  defaults?: unknown;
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
function shardWiringProblems(doc: unknown, shardKeys: string[]): string[] {
  const jobs = jobsOf(doc);
  const problems: string[] = [];
  // A `defaults.run.shell` such as `bash -c true {0}` would run neither pinned step's text.
  if ((doc as { defaults?: unknown }).defaults !== undefined)
    problems.push('the workflow sets defaults');
  for (const id of ['test', 'ci', 'acceptance-parity']) {
    if (jobs[id]?.defaults !== undefined) problems.push(`job ${id} sets defaults`);
  }
  const test = jobs['test'];
  const aggregate = jobs['ci'];
  if (test === undefined) return ['no `test` job'];
  if (aggregate === undefined) return ['no `ci` job'];

  const matrix = test.strategy?.matrix?.shard;
  const listed = Array.isArray(matrix) ? matrix.map(String) : [];
  for (const key of shardKeys) {
    if (!listed.includes(key))
      problems.push(`shard "${key}" is in ${MAP} but not in the test matrix`);
  }
  for (const value of listed) {
    if (!shardKeys.includes(value)) problems.push(`matrix shard "${value}" is not a key of ${MAP}`);
  }
  if (new Set(listed).size !== listed.length) problems.push('the test matrix lists a shard twice');
  const matrixKeys = Object.keys(test.strategy?.matrix ?? {});
  if (matrixKeys.join(',') !== 'shard') {
    problems.push(`the test matrix has keys ${matrixKeys.join(', ')}, not only shard`);
  }
  if (test.strategy?.['fail-fast'] !== false)
    problems.push('the test matrix does not set fail-fast: false');

  const run = test.steps?.find((s) => s.name === RUN_TESTS_STEP);
  if (run?.env?.['SHARD'] !== '${{ matrix.shard }}')
    problems.push('the test step does not take SHARD from matrix.shard');
  if (run?.run !== RUN_TESTS_RUN)
    problems.push(`the test step does not run the pinned command over ${MAP}`);
  for (const key of extraKeys(run)) problems.push(`the test step carries ${key}`);

  if (aggregate.name !== 'Build & Test') problems.push('the ci job is not named Build & Test');
  const needs = Array.isArray(aggregate.needs) ? aggregate.needs : [];
  for (const need of ['setup', 'test', 'acceptance-parity']) {
    if (!needs.includes(need)) problems.push(`Build & Test does not need ${need}`);
  }
  if (aggregate.if !== '${{ always() }}') {
    problems.push('Build & Test does not run with always(), so a failed shard would skip it');
  }
  // The gate's exact form: each result read from `needs` into the env and compared `!= success`, so a
  // failed, cancelled or timed-out job fails it. `= failure` would pass a cancelled shard, and an `if` on
  // the step, or an early `exit 0`, would let any result through.
  const gate = aggregate.steps?.find((s) => s.name === GATE_STEP);
  for (const [need, variable] of [
    ['setup', 'SETUP_RESULT'],
    ['test', 'TEST_RESULT'],
    ['acceptance-parity', 'PARITY_RESULT'],
  ] as const) {
    if (gate?.env?.[variable] !== `\${{ needs.${need}.result }}`) {
      problems.push(`Build & Test does not read needs.${need}.result into ${variable}`);
    }
  }
  if (gate?.run !== GATE_RUN)
    problems.push('the Build & Test gate step does not run the pinned comparison');
  for (const step of aggregate.steps ?? []) {
    for (const key of extraKeys(step))
      problems.push(`Build & Test step "${String(step.name)}" carries ${key}`);
  }

  for (const id of ['setup', 'test', 'acceptance-parity', 'ci']) {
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
  return problems;
}

/** The jobs that run the build and run tiers: each is a full-suite run and may allow no skip. */
const ACCEPTANCE_RUN_JOBS = ['acceptance', 'acceptance-visual'] as const;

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
  const names = (job.steps ?? []).map((s) => String(s.name));
  if (names.join('\n') !== PARITY_STEP_NAMES.join('\n'))
    problems.push(`acceptance parity runs steps ${names.join(', ')}, not the pinned list`);
  for (const pin of PARITY_SETUP) {
    const step = (job.steps ?? []).find((s) => s.name === pin['name']);
    if (step !== undefined && canonical(setupShape(step)) !== canonical(pin))
      problems.push(`acceptance parity setup step "${String(pin['name'])}" departs from its pin`);
  }
  // A capability added to the probes and left undeclared reopens the skip check to every test.
  const structure = (job.steps ?? []).find((s) => s.name === 'Run the structure tier');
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
    if (step.if !== PARITY_IF)
      problems.push(`acceptance parity step "${pin.name}" does not run if !cancelled()`);
    if (JSON.stringify(step.env ?? {}) !== JSON.stringify(pin.env ?? {}))
      problems.push(`acceptance parity step "${pin.name}" does not set its pinned env`);
    for (const key of Object.keys(step).filter((k) => !PARITY_STEP_KEYS.has(k)))
      problems.push(`acceptance parity step "${pin.name}" carries ${key}`);
  }
  return problems;
}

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

    const dropped = doc();
    (dropped.jobs['test']!.strategy!.matrix!.shard as string[]).pop();
    expect(shardWiringProblems(dropped, keys)).toEqual([
      `shard "${keys.at(-1)}" is in ${MAP} but not in the test matrix`,
    ]);

    expect(shardWiringProblems(doc(), [...keys, 'new-shard'])).toEqual([
      `shard "new-shard" is in ${MAP} but not in the test matrix`,
    ]);

    const noAlways = doc();
    delete noAlways.jobs['ci']!.if;
    expect(shardWiringProblems(noAlways, keys)).toEqual([
      'Build & Test does not run with always(), so a failed shard would skip it',
    ]);

    const noTestNeed = doc();
    noTestNeed.jobs['ci']!.needs = ['setup', 'acceptance-parity'];
    expect(shardWiringProblems(noTestNeed, keys)).toEqual(['Build & Test does not need test']);

    const noTimeout = doc();
    delete noTimeout.jobs['test']!['timeout-minutes'];
    expect(shardWiringProblems(noTimeout, keys)).toEqual(['job test sets no timeout-minutes']);

    const noSetupNeed = doc();
    noSetupNeed.jobs['ci']!.needs = ['test', 'acceptance-parity'];
    expect(shardWiringProblems(noSetupNeed, keys)).toEqual(['Build & Test does not need setup']);

    // The acceptance parity guard dropped from the aggregate: its red would no longer block a merge.
    const noParityNeed = doc();
    noParityNeed.jobs['ci']!.needs = ['setup', 'test'];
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
    const visualStepAllow = doc();
    const visualRun = visualStepAllow.jobs['acceptance-visual']!.steps!.find(
      (s) => s.name === 'Run the visual file',
    )!;
    visualRun.env = { ...visualRun.env, [ALLOW_SKIPS_ENV]: '1' };
    expect(shardWiringProblems(visualStepAllow, keys)).toEqual([
      `acceptance-visual step "Run the visual file" sets ${ALLOW_SKIPS_ENV}`,
    ]);
    const shardUndeclared = doc();
    const shardRun = shardUndeclared.jobs['acceptance']!.steps!.find((s) =>
      typeof s.run === 'string' && s.run.includes('test:acceptance:shared'),
    )!;
    shardRun.env = { ...shardRun.env, [CAPABILITIES_ENV]: 'node,pnpm,go,docker' };
    expect(shardWiringProblems(shardUndeclared, keys)).toEqual([
      `acceptance step "${String(shardRun.name)}" does not declare every capability`,
    ]);

    const narrowed = doc();
    parityStep(narrowed, 'Run the structure tier').run = String(
      parityStep(narrowed, 'Run the structure tier').run,
    ).replace('acceptance/tests/structure-', 'acceptance/tests/structure-ci-');
    expect(shardWiringProblems(narrowed, keys)).toEqual([
      'acceptance parity step "Run the structure tier" does not run its pinned command',
    ]);

    const undeclared = doc();
    delete parityStep(undeclared, 'Run the structure tier').env!['GCO_ACCEPTANCE_CAPS'];
    expect(shardWiringProblems(undeclared, keys)).toEqual([
      `the structure tier does not declare every capability (${ALL_CAPABILITIES.join(', ')})`,
      'acceptance parity step "Run the structure tier" does not set its pinned env',
    ]);

    const afterRed = doc();
    delete parityStep(afterRed, 'Check the acceptance inventory and scaffold list').if;
    expect(shardWiringProblems(afterRed, keys)).toEqual([
      'acceptance parity step "Check the acceptance inventory and scaffold list" does not run if !cancelled()',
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
      'Build & Test does not read needs.test.result into TEST_RESULT',
    ]);

    const noParityRead = doc();
    delete gateOf(noParityRead).env!['PARITY_RESULT'];
    expect(shardWiringProblems(noParityRead, keys)).toEqual([
      'Build & Test does not read needs.acceptance-parity.result into PARITY_RESULT',
    ]);

    const failureForm = doc();
    gateOf(failureForm).run = String(gateOf(failureForm).run).replace(
      '[ "$TEST_RESULT" != success ]',
      '[ "$TEST_RESULT" = failure ]',
    );
    expect(shardWiringProblems(failureForm, keys)).toEqual([
      'the Build & Test gate step does not run the pinned comparison',
    ]);

    // V1: the gate skipped on pull requests.
    const pushOnly = doc();
    gateOf(pushOnly).if = "github.event_name == 'push'";
    expect(shardWiringProblems(pushOnly, keys)).toEqual([
      `Build & Test step "${GATE_STEP}" carries if`,
    ]);

    // N7: a custom shell that never runs the comparison.
    const customShell = doc();
    gateOf(customShell).shell = 'bash -c true {0}';
    expect(shardWiringProblems(customShell, keys)).toEqual([
      `Build & Test step "${GATE_STEP}" carries shell`,
    ]);

    // V2: an early exit 0 before the comparisons.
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

    // N1 and its twin: a matrix exclude drops a shard's packages, and an include adds an unmapped one.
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

    // V5: the test step skipped for one shard.
    const skipped = doc();
    runTestsOf(skipped).if = "matrix.shard != 'others'";
    expect(shardWiringProblems(skipped, keys)).toEqual(['the test step carries if']);

    // N5: a failing test command forced green.
    const forced = doc();
    runTestsOf(forced).run = String(runTestsOf(forced).run).replace(
      'run test\n',
      'run test || true\n',
    );
    expect(shardWiringProblems(forced, keys)).toEqual([pinned]);

    // N6: the computed filter ignored for a fixed package.
    const fixed = doc();
    runTestsOf(fixed).run = String(runTestsOf(fixed).run).replace(
      '--filter "$SHARD_FILTER"',
      '--filter ./packages/i18n',
    );
    expect(shardWiringProblems(fixed, keys)).toEqual([pinned]);

    // D1-D3: a defaults shell that runs neither pinned step, at each level.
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
