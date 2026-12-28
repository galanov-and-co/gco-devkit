/**
 * UNIT — `gco-e2e-ci.yml` splits the E2E suite over `shards` jobs when a caller asks for more than one, and runs it as
 * one job, under the same check and artifact names as before, when it does not.
 *
 * Two halves. The structural half reads the workflow: the input, the one-shard job and the shard matrix that share one
 * step list, the names each gives the jobs and the artifacts, and the merge job. The executed half runs the
 * shard-count check and the test step under the runner's `run:` shell, with `pnpm` replaced by a stub that records
 * its arguments.
 *
 * Not checked here: what GitHub shows for each name, that Playwright merges the blobs, and that the shards' tests add
 * up to one unsharded run. That is a caller's run of the workflow.
 */

import { spawnSync } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { afterEach, describe, expect, it } from 'vitest';
import { DEVKIT_ROOT } from '../harness/devkit-root.js';
import { behindHeavyCiGate } from '../harness/heavy-ci-gate.js';
import { classifyRunStep } from '../harness/workflows.js';

const WORKFLOW = path.join(DEVKIT_ROOT, '.github/workflows/gco-e2e-ci.yml');

const CHECK_NAME = 'Full-Stack E2E Tests';
const CHECK_SHARDS = 'Check the shard count';
const RUN_TESTS = 'Run E2E Tests';
const FLEET = "${{ vars.GCO_RUNNER || 'ubuntu-24.04-arm' }}";

interface Step {
  name?: string;
  id?: string;
  if?: string;
  uses?: string;
  run?: string;
  'working-directory'?: string;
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

  it('runs the one-shard job below 2 and the shard matrix from 2, each skipping drafts and bot PRs alike', async () => {
    const one = (await job('e2e_tests')).if ?? '';
    const many = (await job('e2e_shards')).if ?? '';
    expect(one).toMatch(/&& inputs\.shards < 2\)$/);
    expect(many).toMatch(/&& inputs\.shards >= 2\)$/);
    expect(one.replace(/inputs\.shards < 2\)$/, '')).toBe(many.replace(/inputs\.shards >= 2\)$/, ''));
    expect(one).toContain('!github.event.pull_request.draft');
    expect(
      (await job('e2e_tests')).strategy,
      'the one-shard job has no matrix, so GitHub adds no suffix',
    ).toBeUndefined();
  });

  it('runs the same steps in the one-shard job and in every shard', async () => {
    const one = (await job('e2e_tests')).steps;
    expect(one?.length).toBeGreaterThan(10);
    expect((await job('e2e_shards')).steps).toEqual(one);
  });

  it('runs shards 1 to n for n from 2 to 4, and one job for any other value', async () => {
    const expression = (await job('e2e_shards')).strategy?.matrix?.shard ?? '';
    expect(expression).toMatch(/^\$\{\{ fromJSON\(.*\) \}\}$/);
    for (const n of [2, 3, 4]) {
      expect(shardsFor(expression, n), `shards=${n}`).toEqual(
        Array.from({ length: n }, (_, i) => i + 1),
      );
    }
    expect(shardsFor(expression, 5)).toEqual([1]);
    expect(shardsFor(expression, 0)).toEqual([1]);
  });

  it('lets every shard run to the end', async () => {
    expect((await job('e2e_shards')).strategy?.['fail-fast']).toBe(false);
  });

  it('gives every job a literal name', async () => {
    // Each is skipped somewhere (drafts and bot PRs; one shard, or more), and GitHub shows a skipped job's name
    // unevaluated. GitHub adds the shard number to e2e_shards' name: `Full-Stack E2E Tests, shard (1)`.
    expect((await job('e2e_tests')).name).toBe(CHECK_NAME);
    expect((await job('e2e_shards')).name).toBe(`${CHECK_NAME}, shard`);
    expect((await job('e2e_report')).name).toBe(`${CHECK_NAME}, all shards`);
  });

  it('keeps every upload to one shard, or names it per shard above one, so no two shards upload one name', async () => {
    const uploads = ((await job('e2e_tests')).steps ?? []).filter((entry) =>
      entry.uses?.startsWith('actions/upload-artifact@'),
    );
    expect(uploads.length, 'the scan is not vacuous').toBeGreaterThanOrEqual(4);
    for (const upload of uploads) {
      if (upload.if?.includes('inputs.shards == 1')) continue;
      expect(String(upload.with?.['name']), `"${upload.name}" names its shard`).toContain(
        'steps.shard.outputs.n',
      );
    }
  });

  it('uploads the HTML report under its old name from the one job, and per-shard blobs and artifacts above one', async () => {
    expect((await step('e2e_tests', 'Upload E2E HTML Report')).if).toBe(
      'failure() && inputs.shards == 1',
    );
    const blob = await step('e2e_tests', 'Upload E2E blob report');
    expect(blob.if).toBe('always() && inputs.shards > 1');
    expect(blob.with?.['name']).toBe('e2e-blob-report-${{ steps.shard.outputs.n }}');
    expect((await step('e2e_tests', 'Upload E2E Test Artifacts')).with?.['name']).toBe(
      "${{ inputs.shards > 1 && format('e2e-test-artifacts-{0}', steps.shard.outputs.n) || 'e2e-test-artifacts' }}",
    );
    expect((await step('e2e_tests', 'Upload production server log')).with?.['name']).toBe(
      "${{ inputs.shards > 1 && format('e2e-production-server-log-{0}', steps.shard.outputs.n) || 'e2e-production-server-log' }}",
    );
  });

  it('checks the shard count, and gives the shard number, before it checks out anything', async () => {
    expect((await step('e2e_tests', CHECK_SHARDS)).id).toBe('shard');
    expect((await step('e2e_tests', RUN_TESTS)).env?.['SHARD_ARGS']).toBe(
      '${{ steps.shard.outputs.args }}',
    );
    const names = ((await job('e2e_tests')).steps ?? []).map((entry) => entry.name);
    expect(names.indexOf(CHECK_SHARDS)).toBeGreaterThan(-1);
    expect(names.indexOf(CHECK_SHARDS)).toBeLessThan(names.indexOf('Checkout'));
  });
});

describe('gco-e2e-ci — the merge job', () => {
  it('runs only above one shard, after the shards, whatever they ended in, unless they were skipped', async () => {
    const report = await job('e2e_report');
    expect(report.needs).toBe('e2e_shards');
    expect(report.if).toBe(
      behindHeavyCiGate("always() && inputs.shards >= 2 && needs.e2e_shards.result != 'skipped'"),
    );
  });

  it('owns the fleet route and a timeout', async () => {
    const report = await job('e2e_report');
    expect(report['runs-on']).toBe(FLEET);
    expect(report['timeout-minutes']).toBe(10);
  });

  it('on a green run skips every step but the verdict, which needs no checkout', async () => {
    const steps = (await job('e2e_report')).steps ?? [];
    const unconditional = steps.filter((entry) => entry.if === undefined);
    expect(unconditional.map((entry) => entry.name)).toEqual([
      'Record runner identity',
      'Every shard passed',
    ]);
    for (const entry of unconditional) {
      expect(entry['working-directory'], entry.name).toBe('${{ github.workspace }}');
    }
    for (const entry of steps.filter((entry) => entry.if !== undefined)) {
      expect(entry.if, entry.name).toBe("needs.e2e_shards.result != 'success'");
    }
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
    expect(passed.env?.['SHARDS_RESULT']).toBe('${{ needs.e2e_shards.result }}');
    expect(names.at(-1)).toBe('Every shard passed');
    expect(names.indexOf('Upload E2E HTML Report')).toBeLessThan(
      names.indexOf('Every shard passed'),
    );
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
): Promise<{ status: number | null; output: string; stepOutput: string }> {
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
    env: {
      PATH: `${path.join(dir, 'bin')}:${process.env['PATH'] ?? ''}`,
      GITHUB_OUTPUT: path.join(dir, 'github-output'),
      ...stepEnv,
      ...env,
    },
  });
  const stepOutput = await readFile(path.join(dir, 'github-output'), 'utf-8').catch(() => '');
  return { status: result.status, output: `${result.stdout}${result.stderr}`, stepOutput };
}

describe('gco-e2e-ci — the shard steps, executed', () => {
  it('accepts 1 to 4 shards and fails on any other count, naming it', async () => {
    for (const shards of ['1', '2', '3', '4']) {
      expect(
        (await runStep('e2e_tests', CHECK_SHARDS, { SHARDS: shards, JOB_INDEX: '0' })).status,
        shards,
      ).toBe(0);
    }
    for (const shards of ['0', '5', '1.5', '']) {
      const run = await runStep('e2e_tests', CHECK_SHARDS, { SHARDS: shards, JOB_INDEX: '0' });
      expect(run.status, `shards '${shards}'`).not.toBe(0);
      expect(run.output).toContain(`got '${shards}'`);
    }
  });

  it('gives the shard number from the job index, 1 for the one-shard job, even when the count is refused', async () => {
    expect(
      (await runStep('e2e_tests', CHECK_SHARDS, { SHARDS: '1', JOB_INDEX: '0' })).stepOutput,
    ).toBe('n=1\n');
    expect(
      (await runStep('e2e_tests', CHECK_SHARDS, { SHARDS: '3', JOB_INDEX: '2' })).stepOutput,
    ).toBe('n=3\nargs=--shard=3/3 --reporter=blob,list\n');
    expect(
      (await runStep('e2e_tests', CHECK_SHARDS, { SHARDS: '5', JOB_INDEX: '0' })).stepOutput,
    ).toBe('n=1\n');
  });

  it('leaves the test step mapped to the test:e2e script, as the acceptance classifier reads it', async () => {
    expect(classifyRunStep((await step('e2e_tests', RUN_TESTS)).run ?? '')).toEqual({
      kind: 'project-script',
      check: 'test:e2e',
    });
  });

  it('runs the suite as before at one shard', async () => {
    expect(
      (await runStep('e2e_tests', CHECK_SHARDS, { SHARDS: '1', JOB_INDEX: '0' })).stepOutput,
      'no shard flags at one shard',
    ).not.toContain('args=');
    const run = await runStep('e2e_tests', RUN_TESTS, { SHARD_ARGS: '' });
    expect(run.status).toBe(0);
    expect(run.output).toContain('PNPM-ARGS test:e2e\n');
  });

  it('runs its shard with a blob report beside the list output above one shard', async () => {
    const check = await runStep('e2e_tests', CHECK_SHARDS, { SHARDS: '3', JOB_INDEX: '1' });
    expect(check.stepOutput).toBe('n=2\nargs=--shard=2/3 --reporter=blob,list\n');
    const run = await runStep('e2e_tests', RUN_TESTS, {
      SHARD_ARGS: '--shard=2/3 --reporter=blob,list',
    });
    expect(run.status).toBe(0);
    expect(run.output).toContain('PNPM-ARGS test:e2e --shard=2/3 --reporter=blob,list\n');
    expect(run.output).toContain('PNPM-BLOB .e2e/blob-report\n');
  });

  it('passes the merge job only when the shards succeeded', async () => {
    expect(
      (await runStep('e2e_report', 'Every shard passed', { SHARDS_RESULT: 'success' })).status,
    ).toBe(0);
    for (const result of ['failure', 'cancelled']) {
      expect(
        (await runStep('e2e_report', 'Every shard passed', { SHARDS_RESULT: result })).status,
        result,
      ).not.toBe(0);
    }
  });
});
