/**
 * UNIT — `gco-ui-checks.yml`: a red check doesn't hide the next one, each event checks out the commit it is compared
 * with, and several machines share the pages and join their reports.
 *
 * Reads the workflow and runs its test steps with a `pnpm` that prints its arguments. What the checks find is
 * `packages/ui-checks`' own suite; what GitHub makes of the expressions is a caller's run.
 */

import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { describe, expect, it } from 'vitest';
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

/** The arguments the step gives `pnpm`. */
function pnpmArguments(job: 'checks' | 'report', name: string, env: Record<string, string> = {}): string {
  const script = `pnpm() { echo "$*"; }\n${step(job, name).run}`;
  const { stdout, stderr } = spawnSync('bash', ['-ec', script], { env: { ...process.env, ...env }, encoding: 'utf8' });
  expect(stderr).toBe('');
  return stdout.trim();
}

describe('gco-ui-checks.yml', () => {
  it('runs every check after a red one, but none without its build', () => {
    const built = "!cancelled() && steps.build.outcome == 'success'";
    expect(step('checks', 'Page check').if).toBe(`\${{ ${built} }}`);
    expect(step('checks', 'Build main').if).toBe(`\${{ ${built} }}`);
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
    for (const name of ['Upload the report', "Upload this machine's part of the report"]) {
      expect(step('checks', name).with?.['name'], name).toContain('${{ steps.artifact.outputs.suffix }}');
    }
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
      'exec playwright test page-check -c visual/playwright.config.ts --shard=2/3',
    );
    expect(pnpmArguments('report', 'Join the parts')).toBe(
      'exec playwright merge-reports -c visual/playwright.config.ts .visual/blob',
    );
  });
});
