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
 * Leaf imports only: importing the acceptance harness barrel installs process signal
 * handlers and would turn this fast PR gate into an acceptance run.
 */

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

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
  'export GCO_VITEST_SHARD',
  'pnpm -r --workspace-concurrency=1 --filter "$SHARD_FILTER" --if-present run test',
  '',
].join('\n');
/** The only keys the gate and test steps may carry: an `if`, `shell` or `continue-on-error` could each turn a red into a pass. */
const STEP_KEYS = new Set(['name', 'env', 'run']);

/** The keys of a step beyond `name`, `env` and `run`. */
function extraKeys(step: object | undefined): string[] {
  return Object.keys(step ?? {}).filter((k) => !STEP_KEYS.has(k));
}

interface Job {
  name?: unknown;
  needs?: unknown;
  if?: unknown;
  'timeout-minutes'?: unknown;
  defaults?: unknown;
  strategy?: { 'fail-fast'?: unknown; matrix?: { shard?: unknown; [key: string]: unknown } };
  steps?: {
    name?: unknown;
    if?: unknown;
    shell?: unknown;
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
  for (const id of ['test', 'ci']) {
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
  return problems;
}

describe('Build & Test — shards, map and aggregate agree (gco-devkit#1149)', () => {
  it('the real workflow runs every shard of the map behind one Build & Test', async () => {
    const keys = Object.keys((JSON.parse(await read(MAP)) as { shards: object }).shards);
    // Non-vacuity: the map has the shards the split was measured for.
    expect(keys).toEqual(
      expect.arrayContaining(['create-gco-app-1', 'create-gco-app-2', 'i18n-1', 'i18n-2']),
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
