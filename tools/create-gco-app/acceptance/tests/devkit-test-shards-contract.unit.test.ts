/**
 * UNIT — devkit's `Build & Test` runs every shard of ci-test-shards.json, and fails
 * when setup or any shard fails (gco-devkit#1149).
 *
 * The root `ci-test-shards.mjs check` holds the map to the workspace: each package with
 * a test script is in exactly one shard. This file holds the workflow to the map: the
 * `test` job's matrix is exactly the map's shard keys, the shard step selects its
 * packages from the map, and the `ci` job, the one named `Build & Test`, needs `setup`
 * and `test`, runs whatever they returned and fails unless both succeeded. A shard key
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
const GATE_STEP = 'Require setup and every test shard to succeed';

interface Job {
  name?: unknown;
  needs?: unknown;
  if?: unknown;
  'timeout-minutes'?: unknown;
  strategy?: { 'fail-fast'?: unknown; matrix?: { shard?: unknown } };
  steps?: { name?: unknown; run?: unknown; env?: Record<string, unknown> }[];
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
  const test = jobs['test'];
  const aggregate = jobs['ci'];
  if (test === undefined) return ['no `test` job'];
  if (aggregate === undefined) return ['no `ci` job'];

  const matrix = test.strategy?.matrix?.shard;
  const listed = Array.isArray(matrix) ? matrix.map(String) : [];
  for (const key of shardKeys) {
    if (!listed.includes(key)) problems.push(`shard "${key}" is in ${MAP} but not in the test matrix`);
  }
  for (const value of listed) {
    if (!shardKeys.includes(value)) problems.push(`matrix shard "${value}" is not a key of ${MAP}`);
  }
  if (new Set(listed).size !== listed.length) problems.push('the test matrix lists a shard twice');
  if (test.strategy?.['fail-fast'] !== false) problems.push('the test matrix does not set fail-fast: false');

  const run = test.steps?.find((s) => s.name === 'Run tests (if test scripts exist)');
  if (run?.env?.['SHARD'] !== '${{ matrix.shard }}') problems.push('the test step does not take SHARD from matrix.shard');
  if (typeof run?.run !== 'string' || !run.run.includes('node ci-test-shards.mjs filter "$SHARD"')) {
    problems.push(`the test step does not select its packages with ${MAP}`);
  }

  if (aggregate.name !== 'Build & Test') problems.push('the ci job is not named Build & Test');
  const needs = Array.isArray(aggregate.needs) ? aggregate.needs : [];
  for (const need of ['setup', 'test']) {
    if (!needs.includes(need)) problems.push(`Build & Test does not need ${need}`);
  }
  if (aggregate.if !== '${{ always() }}') {
    problems.push('Build & Test does not run with always(), so a failed shard would skip it');
  }
  // The gate's exact form: each result read from `needs` into the env and compared `!= success`, so a
  // failed, cancelled or timed-out job fails it. `= failure` would pass a cancelled shard.
  const gate = aggregate.steps?.find((s) => s.name === GATE_STEP);
  const gateRun = typeof gate?.run === 'string' ? gate.run : '';
  for (const [need, variable] of [
    ['setup', 'SETUP_RESULT'],
    ['test', 'TEST_RESULT'],
  ] as const) {
    if (gate?.env?.[variable] !== `\${{ needs.${need}.result }}`) {
      problems.push(`Build & Test does not read needs.${need}.result into ${variable}`);
    }
    if (!gateRun.includes(`[ "$${variable}" != success ]`)) {
      problems.push(`Build & Test does not compare ${variable} != success`);
    }
  }
  if (!/^\s*exit 1\s*$/m.test(gateRun)) problems.push('Build & Test does not exit 1 on a non-success result');

  for (const id of ['setup', 'test', 'ci']) {
    if (typeof jobs[id]?.['timeout-minutes'] !== 'number') problems.push(`job ${id} sets no timeout-minutes`);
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
    noTestNeed.jobs['ci']!.needs = ['setup'];
    expect(shardWiringProblems(noTestNeed, keys)).toEqual(['Build & Test does not need test']);

    const noTimeout = doc();
    delete noTimeout.jobs['test']!['timeout-minutes'];
    expect(shardWiringProblems(noTimeout, keys)).toEqual(['job test sets no timeout-minutes']);

    const noSetupNeed = doc();
    noSetupNeed.jobs['ci']!.needs = ['test'];
    expect(shardWiringProblems(noSetupNeed, keys)).toEqual(['Build & Test does not need setup']);

    const renamed = doc();
    renamed.jobs['ci']!.name = 'Build and Test';
    expect(shardWiringProblems(renamed, keys)).toEqual(['the ci job is not named Build & Test']);

    const gateOf = (d: { jobs: Record<string, Job> }) => d.jobs['ci']!.steps!.find((s) => s.name === GATE_STEP)!;

    const noTestRead = doc();
    delete gateOf(noTestRead).env!['TEST_RESULT'];
    expect(shardWiringProblems(noTestRead, keys)).toEqual([
      'Build & Test does not read needs.test.result into TEST_RESULT',
    ]);

    const failureForm = doc();
    gateOf(failureForm).run = String(gateOf(failureForm).run).replace(
      '[ "$TEST_RESULT" != success ]',
      '[ "$TEST_RESULT" = failure ]',
    );
    expect(shardWiringProblems(failureForm, keys)).toEqual(['Build & Test does not compare TEST_RESULT != success']);

    const failFast = doc();
    delete failFast.jobs['test']!.strategy!['fail-fast'];
    expect(shardWiringProblems(failFast, keys)).toEqual(['the test matrix does not set fail-fast: false']);
  });
});
