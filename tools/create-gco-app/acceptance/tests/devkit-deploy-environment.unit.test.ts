/**
 * UNIT — which environments `gco-workers-deploy.yml` treats as production.
 *
 * A caller passes `environment` as a class name (`staging`, `production`) or as an environment code
 * (`stg`, `prod`: gco-platform's rendered deployments, one `[env.<code>]` each). The one mapping is
 * `.github/actions/deploy-environment/environments.mjs`. These rows pin that the reusable's two
 * production-only guards read it and nothing else:
 *
 * - the `deploy-environment` action's step, EXECUTED with bash for every code: its `class` output,
 *   and a refusal for a code that is no deploy environment;
 * - `validate` runs that action and exports its class; the pseudo-scan job's `if` reads that output,
 *   evaluated per code, and the scan dry-runs the caller's own `--env`;
 * - no file on the deploy path compares the raw environment with `production` (the route guard's
 *   own rows, `devkit-route-guard.unit.test.ts`, run `prod` through it).
 */

import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEVKIT_ROOT } from '../harness/devkit-root.js';

const ACTION_DIR = path.join(DEVKIT_ROOT, '.github/actions/deploy-environment');
const WORKERS = '.github/workflows/gco-workers-deploy.yml';

interface Step {
  id?: string;
  uses?: string;
  run?: string;
  env?: Record<string, string>;
  with?: Record<string, unknown>;
}
interface Job {
  if?: string;
  needs?: string | string[];
  outputs?: Record<string, string>;
  steps?: Step[];
}
interface Action {
  inputs: Record<string, unknown>;
  outputs: Record<string, { value: string }>;
  runs: { using: string; steps: Step[] };
}

const read = (rel: string): string => readFileSync(path.join(DEVKIT_ROOT, rel), 'utf-8');
const workflow = parseYaml(read(WORKERS)) as { jobs: Record<string, Job> };

let scratch = '';
beforeAll(() => {
  scratch = mkdtempSync(path.join(tmpdir(), 'gco-deploy-environment-'));
});
afterAll(() => {
  if (scratch) rmSync(scratch, { recursive: true, force: true });
});

/** Runs the action's one step with bash as the runner would; returns its exit status, log and outputs. */
function classify(code: string, withOutput = true): { status: number; out: string; outputs: string } {
  const action = parseYaml(read('.github/actions/deploy-environment/action.yml')) as Action;
  const steps = action.runs.steps;
  expect(steps).toHaveLength(1);
  const step = steps[0]!;
  expect(step.env?.['ENVIRONMENT']).toBe('${{ inputs.environment }}');
  const output = path.join(scratch, `out-${code || 'empty'}`);
  writeFileSync(output, '');
  const env: NodeJS.ProcessEnv = { ...process.env, ENVIRONMENT: code, GITHUB_ACTION_PATH: ACTION_DIR };
  if (withOutput) env['GITHUB_OUTPUT'] = output;
  else delete env['GITHUB_OUTPUT'];
  try {
    const out = execFileSync('bash', ['-e', '-c', step.run ?? ''], { env, encoding: 'utf-8' });
    return { status: 0, out, outputs: readFileSync(output, 'utf-8') };
  } catch (error) {
    const e = error as { status?: number; stdout?: string };
    return { status: e.status ?? -1, out: e.stdout ?? '', outputs: readFileSync(output, 'utf-8') };
  }
}

describe('deploy-environment action', () => {
  it.each([
    ['staging', 'staging'],
    ['stg', 'staging'],
    ['production', 'production'],
    ['prod', 'production'],
  ])('%s is %s', (code, expected) => {
    const r = classify(code);
    expect(r.status, r.out).toBe(0);
    expect(r.outputs).toBe(`class=${expected}\n`);
  });

  it.each(['dev', 'Production', 'PROD', '', 'constructor'])('refuses %j, writing no class', (code) => {
    const r = classify(code);
    expect(r.status).toBe(1);
    expect(r.out).toMatch(/^::error::.*is not a deploy environment \(staging, stg, production, prod\)/m);
    expect(r.outputs).toBe('');
  });

  it('fails closed: a valid code with nowhere to write its class fails the step', () => {
    const r = classify('prod', false);
    expect(r.status).toBe(1);
    expect(r.out).toMatch(/^::error::.*GITHUB_OUTPUT/m);
  });

  it('exports the step output as `class`', () => {
    const action = parseYaml(read('.github/actions/deploy-environment/action.yml')) as Action;
    const id = action.runs.steps[0]!.id;
    expect(action.outputs['class']?.value).toBe(`\${{ steps.${id}.outputs.class }}`);
  });
});

describe('gco-workers-deploy.yml production guards', () => {
  const validate = workflow.jobs['validate']!;
  const scan = workflow.jobs['pseudo-scan']!;
  const IF = "inputs.enable-pseudo-scan && needs.validate.outputs.environment-class != 'staging'";

  it('validate classifies inputs.environment with the action and exports the class', () => {
    const step = (validate.steps ?? []).find((s) => s.uses?.includes('/.github/actions/deploy-environment@'));
    expect(step?.uses).toBe('galanov-and-co/gco-devkit/.github/actions/deploy-environment@v1');
    expect(step?.with?.['environment']).toBe('${{ inputs.environment }}');
    expect(validate.outputs?.['environment-class']).toBe(`\${{ steps.${step?.id}.outputs.class }}`);
  });

  it('the pseudo-scan runs when enabled unless the class is staging, so a missing class still scans', () => {
    expect(scan.if).toBe(IF);
    expect([scan.needs].flat()).toContain('validate');
    // The `if` evaluated per code, the class taken from the action itself; an absent output reads as ''.
    const gate = (cls: string, enabled: boolean): boolean => enabled && cls !== 'staging';
    const runs = (code: string, enabled: boolean): boolean =>
      gate(/^class=(.*)$/m.exec(classify(code).outputs)?.[1] ?? '', enabled);
    expect(['staging', 'stg', 'production', 'prod'].filter((c) => runs(c, true))).toEqual(['production', 'prod']);
    expect(['production', 'prod'].filter((c) => runs(c, false))).toEqual([]);
    expect(gate('', true)).toBe(true);
  });

  it("the scan dry-runs the caller's own wrangler env, so prod reads [env.prod]", () => {
    const step = (scan.steps ?? []).find((s) => s.uses?.includes('/.github/actions/pseudo-scan@'));
    expect(step?.with?.['target']).toBe('wrangler');
    expect(step?.with?.['wrangler-env']).toBe('${{ inputs.environment }}');
  });

  it('every action the Workers deploy passes the environment to names the accepted codes', () => {
    for (const file of [
      '.github/actions/apply-d1-migrations/action.yml',
      '.github/actions/deploy-workers/action.yml',
      '.github/actions/check-routes/action.yml',
    ]) {
      const action = parseYaml(read(file)) as { inputs: Record<string, { description?: string }> };
      expect(action.inputs['environment']?.description, file).toMatch(/staging, production, stg or prod/);
    }
  });

  it('no file on the deploy path compares the raw environment with production', () => {
    const files = [
      WORKERS,
      '.github/actions/deploy-workers/action.yml',
      '.github/actions/deploy-workers/route-guard.mjs',
      '.github/actions/check-routes/action.yml',
    ];
    for (const file of files) {
      const text = read(file);
      expect(text, file).not.toMatch(/inputs\.environment\s*==\s*'production'/);
      expect(text, file).not.toMatch(/environment\s*===?\s*['"]production['"]/);
    }
    expect(read('.github/actions/deploy-workers/route-guard.mjs')).toMatch(
      /from '\.\.\/deploy-environment\/environments\.mjs'/,
    );
  });
});
