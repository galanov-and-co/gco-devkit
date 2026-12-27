/**
 * UNIT — `gco-ui-checks.yml`: a red check doesn't hide the next one, each event checks out the commit it is compared
 * with, and several machines share the pages and join their reports, or say whose part is missing.
 *
 * Reads the workflow and runs its steps with a `pnpm` that prints its arguments. What the checks find is
 * `packages/ui-checks`' own suite; what GitHub makes of the expressions is a caller's run.
 */

import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DEVKIT_ROOT } from '../harness/devkit-root.js';

interface Step {
  name: string;
  if?: string;
  run?: string;
  with?: Record<string, unknown>;
}
interface Workflow {
  concurrency: { group: string };
  jobs: Record<'checks' | 'report', { if: string; strategy?: { matrix: { shard: string } }; steps: Step[] }>;
}

const workflow = parseYaml(
  readFileSync(path.join(DEVKIT_ROOT, '.github/workflows/gco-ui-checks.yml'), 'utf8'),
) as Workflow;

function step(job: 'checks' | 'report', name: string): Step {
  const found = workflow.jobs[job].steps.find((entry) => entry.name === name);
  if (!found) throw new Error(`${job} has no step "${name}"`);
  return found;
}

let folder: string;
beforeEach(() => {
  folder = mkdtempSync(path.join(tmpdir(), 'ui-checks-workflow-'));
});
afterEach(() => {
  rmSync(folder, { recursive: true, force: true });
});

/** Runs a step in `folder`, with a `pnpm` that prints its arguments. */
function runStep(job: 'checks' | 'report', name: string, env: Record<string, string> = {}) {
  const page = path.join(folder, 'page.md');
  const output = path.join(folder, 'output');
  writeFileSync(page, '');
  writeFileSync(output, '');
  const script = `pnpm() { echo "$*"; }\n${step(job, name).run}`;
  const { status, stdout, stderr } = spawnSync('bash', ['-ec', script], {
    cwd: folder,
    env: { ...process.env, GITHUB_STEP_SUMMARY: page, GITHUB_OUTPUT: output, ...env },
    encoding: 'utf8',
  });
  expect(stderr).toBe('');
  return { status, stdout: stdout.trim(), page: readFileSync(page, 'utf8'), output: readFileSync(output, 'utf8') };
}

const pnpmArguments = (...args: Parameters<typeof runStep>): string => runStep(...args).stdout;

describe('gco-ui-checks.yml', () => {
  it('runs every check after a red one, but none without its build', () => {
    const built = "!cancelled() && steps.build.outcome == 'success'";
    expect(step('checks', 'Page check').if).toBe(`\${{ ${built} }}`);
    expect(step('checks', 'Build main').if).toBe(`\${{ ${built} && github.ref != 'refs/heads/main' }}`);
    expect(step('checks', 'Compare with main').if).toBe("${{ !cancelled() && steps.build-main.outcome == 'success' }}");
    expect(step('checks', 'Component browser tests').if).toBe(`\${{ ${built} && matrix.shard == 1 }}`);
    expect(step('checks', 'Upload the report').if).toBe('${{ !cancelled() && inputs.shards == 1 }}');
    expect(workflow.jobs.report.if).toMatch(/^!cancelled\(\) && inputs\.shards > 1 &&/);
  });

  it("checks out a pull request with its parent, and a run by hand with main's history", () => {
    expect(step('checks', 'Checkout').with?.['fetch-depth']).toBe("${{ github.event_name == 'pull_request' && 2 || 0 }}");
  });

  it('keeps two calls in one run apart', () => {
    expect(workflow.concurrency.group).toContain('${{ inputs.path }}');
    // At the end of each name, so that the parts of `website/web` don't match those of `website/web-admin`.
    const ownFolder = /-\$\{\{ steps\.artifact\.outputs\.suffix \}\}$/;
    expect(step('checks', 'Upload the report').with?.['name']).toMatch(ownFolder);
    expect(step('checks', "Upload this machine's part of the report").with?.['name']).toMatch(ownFolder);
    expect(step('report', 'Download the parts').with?.['pattern']).toMatch(ownFolder);
  });

  it('gives n machines the parts 1 to n', () => {
    const lists = /^\$\{\{ fromJSON\('(.+)'\)\[inputs\.shards\] \}\}$/.exec(workflow.jobs.checks.strategy!.matrix.shard);
    expect(JSON.parse(lists![1]!)).toEqual([[], [1], [1, 2], [1, 2, 3], [1, 2, 3, 4]]);
  });

  it('compares with the project’s own reporter on one machine, and in joinable parts on several', () => {
    const compare = 'exec playwright test compare -c visual/playwright.config.ts --shard=';
    expect(pnpmArguments('checks', 'Compare with main', { SHARD: '1/1', REPORTER: '' })).toBe(`${compare}1/1`);
    expect(pnpmArguments('checks', 'Compare with main', { SHARD: '2/3', REPORTER: 'blob' })).toBe(
      `${compare}2/3 --reporter=blob`,
    );
    expect(pnpmArguments('checks', 'Page check', { SHARD: '2/3' })).toBe(
      'exec playwright test page-check -c visual/playwright.config.ts --shard=2/3 --reporter=list,github',
    );
    expect(pnpmArguments('report', 'Join the parts')).toBe(
      'exec playwright merge-reports -c visual/playwright.config.ts .visual/blob',
    );
  });

  it('names a machine whose part is missing on the page, and ends red', () => {
    mkdirSync(path.join(folder, '.visual/blob'), { recursive: true });
    for (const n of [1, 3]) writeFileSync(path.join(folder, `.visual/blob/part-${n}.zip`), '');
    const gap = runStep('report', 'Name the missing parts', { SHARDS: '3' });
    expect(gap.page).toContain("these didn't compare their pages: 2**");
    expect(gap.output).toBe('missing= 2\n');

    writeFileSync(path.join(folder, '.visual/blob/part-2.zip'), '');
    const whole = runStep('report', 'Name the missing parts', { SHARDS: '3' });
    expect([whole.page, whole.output]).toEqual(['', 'missing=\n']);

    // Without a finished download nobody knows what is missing.
    expect(step('report', 'Name the missing parts').if).toBeUndefined();

    const end = (RESULT: string, MISSING: string) => runStep('report', 'Every machine passed', { RESULT, MISSING }).status;
    expect(end('success', '')).toBe(0);
    expect(end('failure', '')).toBe(1);
    expect(end('success', ' 2')).toBe(1);
    expect(step('report', 'Every machine passed').if).toBe('${{ !cancelled() }}');
  });

  it('runs component tests where the project has them, and says so where it has none', () => {
    const manifest = path.join(folder, 'package.json');
    writeFileSync(manifest, '{"scripts":{"test:components":"playwright test"}}');
    expect(pnpmArguments('checks', 'Component browser tests')).toBe('test:components');
    writeFileSync(manifest, '{"scripts":{"build":"vite build"}}');
    expect(pnpmArguments('checks', 'Component browser tests')).toMatch(/^No component browser tests/);
  });
});
