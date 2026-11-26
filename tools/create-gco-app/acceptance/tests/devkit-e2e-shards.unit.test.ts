/**
 * UNIT — `gco-e2e-ci.yml` splits the E2E suite over `shards` jobs when a caller asks for more than one, and runs it as
 * one job, under the same check and artifact names as before, when it does not.
 *
 * Two halves. The structural half reads the workflow: the input, the matrix each value gives, the names each value
 * gives the jobs and the artifacts, and the merge job. The executed half runs the shard-count check and the test step
 * under the runner's `run:` shell, with `pnpm` replaced by a stub that records its arguments.
 *
 * Not checked here: that GitHub names a one-leg matrix job without a suffix, that Playwright merges the blobs, and
 * that the shards' tests add up to one unsharded run. That is a caller's run of the workflow.
 */

import { spawnSync } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { afterEach, describe, expect, it } from 'vitest';
import { DEVKIT_ROOT } from '../harness/devkit-root.js';

const WORKFLOW = path.join(DEVKIT_ROOT, '.github/workflows/gco-e2e-ci.yml');

const CHECK_NAME = 'Full-Stack E2E Tests';
const CHECK_SHARDS = 'Check the shard count';
const RUN_TESTS = 'Run E2E Tests';
const FLEET = "${{ vars.GCO_RUNNER || 'ubuntu-24.04-arm' }}";

interface Step {
  name?: string;
  if?: string;
  uses?: string;
  run?: string;
  env?: Record<string, string>;
  with?: Record<string, string | boolean>;
}

interface Job {
  name?: string;
  needs?: string;
  if?: string;
  'runs-on'?: string;
  'timeout-minutes'?: number;
  strategy?: { 'fail-fast'?: boolean; matrix?: { shard?: string } };
  steps?: Step[];
}

interface Workflow {
  on: { workflow_call: { inputs: Record<string, Record<string, unknown>> } };
  jobs: Record<string, Job>;
}

async function workflow(): Promise<Workflow> {
  return parseYaml(await readFile(WORKFLOW, 'utf-8')) as Workflow;
}

async function job(id: string): Promise<Job> {
  const found = (await workflow()).jobs[id];
  expect(found, `job ${id}`).toBeDefined();
  return found!;
}

async function step(jobId: string, name: string): Promise<Step> {
  const found = ((await job(jobId)).steps ?? []).filter((entry) => entry.name === name);
  expect(found, `${jobId} has ${found.length} steps named "${name}"`).toHaveLength(1);
  return found[0]!;
}

/**
 * The shard list the matrix expression gives for `shards`: the expression is a chain of
 * `inputs.shards == N && '[...]'` terms and a final `|| '[...]'` fallback, read here as GitHub evaluates it.
 */
function shardsFor(expression: string, shards: number): number[] {
  const terms = [...expression.matchAll(/inputs\.shards == (\d+) && '(\[[\d,]+\])'/g)];
  expect(terms.length, 'the matrix expression names its shard lists').toBeGreaterThan(0);
  for (const [, n, list] of terms) {
    if (Number(n) === shards) return JSON.parse(list!) as number[];
  }
  const fallback = /\|\| '(\[[\d,]+\])'\) \}\}$/.exec(expression);
  expect(fallback, 'the matrix expression ends in a fallback list').not.toBeNull();
  return JSON.parse(fallback![1]!) as number[];
}

describe('gco-e2e-ci — the shards input', () => {
  it('declares one optional number input, 1 by default', async () => {
    const input = (await workflow()).on.workflow_call.inputs['shards'];
    expect(input).toMatchObject({ type: 'number', required: false, default: 1 });
  });

  it('runs shards 1 to n for n from 1 to 4, and one job for any other value', async () => {
    const expression = (await job('e2e_tests')).strategy?.matrix?.shard ?? '';
    expect(expression).toMatch(/^\$\{\{ fromJSON\(.*\) \}\}$/);
    for (const n of [1, 2, 3, 4]) {
      expect(shardsFor(expression, n), `shards=${n}`).toEqual(Array.from({ length: n }, (_, i) => i + 1));
    }
    expect(shardsFor(expression, 5)).toEqual([1]);
    expect(shardsFor(expression, 0)).toEqual([1]);
  });

  it('lets every shard run to the end', async () => {
    expect((await job('e2e_tests')).strategy?.['fail-fast']).toBe(false);
  });

  it('keeps the check name at one shard, names each shard above one, and gives the merge job one literal name', async () => {
    expect((await job('e2e_tests')).name).toBe(
      `\${{ inputs.shards > 1 && format('${CHECK_NAME}, shard {0} of {1}', matrix.shard, inputs.shards) || '${CHECK_NAME}' }}`,
    );
    // Literal: the merge job is skipped at one shard, and GitHub shows a skipped job's name unevaluated.
    expect((await job('e2e_report')).name).toBe(`${CHECK_NAME}, all shards`);
  });

  it('uploads the HTML report under its old name from the one job, and per-shard blobs and artifacts above one', async () => {
    expect((await step('e2e_tests', 'Upload E2E HTML Report')).if).toBe('always() && inputs.shards == 1');
    const blob = await step('e2e_tests', 'Upload E2E blob report');
    expect(blob.if).toBe('always() && inputs.shards > 1');
    expect(blob.with?.['name']).toBe('e2e-blob-report-${{ matrix.shard }}');
    expect((await step('e2e_tests', 'Upload E2E Test Artifacts')).with?.['name']).toBe(
      "${{ inputs.shards > 1 && format('e2e-test-artifacts-{0}', matrix.shard) || 'e2e-test-artifacts' }}",
    );
  });

  it('checks the shard count before it checks out anything', async () => {
    const names = ((await job('e2e_tests')).steps ?? []).map((entry) => entry.name);
    expect(names.indexOf(CHECK_SHARDS)).toBeGreaterThan(-1);
    expect(names.indexOf(CHECK_SHARDS)).toBeLessThan(names.indexOf('Checkout'));
  });
});

describe('gco-e2e-ci — the merge job', () => {
  it('runs only above one shard, after the shards, whatever they ended in, unless they were skipped', async () => {
    const report = await job('e2e_report');
    expect(report.needs).toBe('e2e_tests');
    expect(report.if).toBe("always() && inputs.shards > 1 && needs.e2e_tests.result != 'skipped'");
  });

  it('owns the fleet route and a timeout', async () => {
    const report = await job('e2e_report');
    expect(report['runs-on']).toBe(FLEET);
    expect(report['timeout-minutes']).toBe(10);
  });

  it('merges every shard blob into the HTML report under its old name, then fails unless every shard passed', async () => {
    const steps = (await job('e2e_report')).steps ?? [];
    const names = steps.map((entry) => entry.name);
    const download = await step('e2e_report', 'Download blob reports');
    expect(download.with).toMatchObject({ pattern: 'e2e-blob-report-*', 'merge-multiple': true });
    const merge = await step('e2e_report', 'Merge reports');
    expect(merge.run).toBe('pnpm exec playwright merge-reports --reporter=html .e2e/blob-reports');
    expect(merge.env?.['PLAYWRIGHT_HTML_OUTPUT_DIR']).toBe('.e2e/html-report');
    const upload = await step('e2e_report', 'Upload E2E HTML Report');
    expect(upload.with?.['name']).toBe('e2e-html-report');
    const passed = await step('e2e_report', 'Every shard passed');
    expect(passed.env?.['SHARDS_RESULT']).toBe('${{ needs.e2e_tests.result }}');
    expect(names.at(-1)).toBe('Every shard passed');
    expect(names.indexOf('Upload E2E HTML Report')).toBeLessThan(names.indexOf('Every shard passed'));
  });
});

/** The runner's shell for a `run:` with no `shell:` key: `bash -e {0}`. */
const STEP_SHELL = ['bash', '-e', '-c'] as const;

/** The stand-in for `pnpm`: it records its arguments and the blob directory it was handed. */
const PNPM_STUB = `#!/bin/sh
echo "PNPM-ARGS $*"
echo "PNPM-BLOB \${PLAYWRIGHT_BLOB_OUTPUT_DIR:-unset}"
`;

const created: string[] = [];

afterEach(async () => {
  for (const dir of created.splice(0)) await rm(dir, { recursive: true, force: true });
});

async function runStep(
  jobId: string,
  name: string,
  env: Record<string, string>,
): Promise<{ status: number | null; output: string }> {
  const dir = await mkdtemp(path.join(tmpdir(), 'gco-e2e-shards-'));
  created.push(dir);
  await mkdir(path.join(dir, 'bin'));
  await writeFile(path.join(dir, 'bin/pnpm'), PNPM_STUB);
  await chmod(path.join(dir, 'bin/pnpm'), 0o755);
  const found = await step(jobId, name);
  const [shell, ...flags] = STEP_SHELL;
  const stepEnv = Object.fromEntries(
    Object.entries(found.env ?? {}).filter(([, value]) => !value.includes('${{')),
  );
  const result = spawnSync(shell, [...flags, found.run ?? ''], {
    cwd: dir,
    encoding: 'utf-8',
    env: { PATH: `${path.join(dir, 'bin')}:${process.env['PATH'] ?? ''}`, ...stepEnv, ...env },
  });
  return { status: result.status, output: `${result.stdout}${result.stderr}` };
}

describe('gco-e2e-ci — the shard steps, executed', () => {
  it('accepts 1 to 4 shards and fails on any other count, naming it', async () => {
    for (const shards of ['1', '2', '3', '4']) {
      expect((await runStep('e2e_tests', CHECK_SHARDS, { SHARDS: shards })).status, shards).toBe(0);
    }
    for (const shards of ['0', '5', '1.5', '']) {
      const run = await runStep('e2e_tests', CHECK_SHARDS, { SHARDS: shards });
      expect(run.status, `shards '${shards}'`).not.toBe(0);
      expect(run.output).toContain(`got '${shards}'`);
    }
  });

  it('runs the suite as before at one shard', async () => {
    const run = await runStep('e2e_tests', RUN_TESTS, { SHARD: '1', SHARDS: '1' });
    expect(run.status).toBe(0);
    expect(run.output).toContain('PNPM-ARGS test:e2e\n');
  });

  it("runs its shard with a blob report beside the list output above one shard", async () => {
    const run = await runStep('e2e_tests', RUN_TESTS, { SHARD: '2', SHARDS: '3' });
    expect(run.status).toBe(0);
    expect(run.output).toContain('PNPM-ARGS test:e2e --shard=2/3 --reporter=blob,list\n');
    expect(run.output).toContain('PNPM-BLOB .e2e/blob-report\n');
  });

  it('passes the merge job only when the shards succeeded', async () => {
    expect((await runStep('e2e_report', 'Every shard passed', { SHARDS_RESULT: 'success' })).status).toBe(0);
    for (const result of ['failure', 'cancelled']) {
      expect((await runStep('e2e_report', 'Every shard passed', { SHARDS_RESULT: result })).status, result).not.toBe(0);
    }
  });
});
