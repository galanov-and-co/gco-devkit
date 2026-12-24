/**
 * UNIT — the Cloudflare account id reaches every step of `gco-workers-deploy.yml` that addresses the account, and only those.
 *
 * Without `CLOUDFLARE_ACCOUNT_ID` wrangler has to look the account up; Cloudflare documents the variable with
 * account-owned tokens. So the reusable takes an optional account-id secret, `CLOUDFLARE__CI_PROD__ACCOUNT_ID`, and
 * hands it to the
 * actions that read or change the account: `deploy-workers` sets it on the class guard, the deploy and the read-back,
 * `apply-d1-migrations` gives it to wrangler-action as `accountId`, the one place wrangler-action reads it from, and
 * `check-routes` sets it on the class guard. The route guard addresses zones, never the account. Unset, the value is
 * empty: wrangler treats that as unset, and the class guard looks the account up. The secret is read by the name the input
 * `cloudflare-account-id-secret` gives, which defaults to that full name; no old-name fallback remains.
 */

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { describe, expect, it } from 'vitest';
import { DEVKIT_ROOT } from '../harness/devkit-root.js';

interface Step {
  name?: string;
  uses?: string;
  run?: string;
  env?: Record<string, string>;
  with?: Record<string, unknown>;
}
interface Input {
  required?: boolean;
  default?: string;
}

const WORKFLOW = '.github/workflows/gco-workers-deploy.yml';
const TAKERS = ['apply-d1-migrations', 'check-routes', 'deploy-workers'];
const SECRET = '${{ secrets[inputs.cloudflare-account-id-secret] }}';
const INPUT = '${{ inputs.cloudflare-account-id }}';

const load = <T>(rel: string): T =>
  parseYaml(readFileSync(path.join(DEVKIT_ROOT, rel), 'utf-8')) as T;

const workflow = load<{
  on: { workflow_call: { secrets: Record<string, { required?: boolean }> } };
  env?: Record<string, string>;
  jobs: Record<string, { env?: Record<string, string>; steps?: Step[] }>;
}>(WORKFLOW);

/** Whether an `env:` map names the account id, by its name or by the secret or input it is read from. */
const namesIt = (env: Record<string, string> | undefined): boolean =>
  Object.entries(env ?? {}).some(
    ([key, value]) =>
      key === 'CLOUDFLARE_ACCOUNT_ID' ||
      /CLOUDFLARE_ACCOUNT_ID|CLOUDFLARE__CI_PROD__ACCOUNT_ID|cloudflare-account-id/.test(String(value)),
  );

const action = (name: string) =>
  load<{ inputs: Record<string, Input>; runs: { steps: Step[] } }>(
    `.github/actions/${name}/action.yml`,
  );

const actionOf = (step: Step) => step.uses?.replace(/^.*\/actions\/([^@]+)@.*$/, '$1');

describe('gco-workers-deploy.yml', () => {
  it('declares the account id under its full name alone, optional', () => {
    expect(workflow.on.workflow_call.secrets['CLOUDFLARE__CI_PROD__ACCOUNT_ID']).toEqual({ required: false });
    expect(workflow.on.workflow_call.secrets['CLOUDFLARE_ACCOUNT_ID']).toBeUndefined();
  });

  it('passes the secret to the actions that address the account, and to no other', () => {
    const steps = Object.values(workflow.jobs).flatMap((job) => job.steps ?? []);
    const given = steps.filter((step) => step.with?.['cloudflare-account-id'] !== undefined);
    expect(given.map(actionOf).sort()).toEqual(TAKERS);
    for (const step of given) expect(step.with?.['cloudflare-account-id'], step.name).toBe(SECRET);
  });

  it("sets it in no env: not the workflow's, not a job's, not a step's", () => {
    expect(namesIt(workflow.env), 'workflow env').toBe(false);
    for (const [id, job] of Object.entries(workflow.jobs)) {
      expect(namesIt(job.env), `job ${id} env`).toBe(false);
      for (const step of job.steps ?? [])
        expect(namesIt(step.env), `${id}: ${step.name}`).toBe(false);
    }
  });
});

describe.each(TAKERS)('%s action', (name) => {
  it('takes the account id as an optional input that defaults to empty', () => {
    expect(action(name).inputs['cloudflare-account-id']).toMatchObject({
      required: false,
      default: '',
    });
  });
});

it('apply-d1-migrations gives it to wrangler-action as accountId', () => {
  const wrangler = action('apply-d1-migrations').runs.steps.filter((step) =>
    step.uses?.startsWith('cloudflare/wrangler-action@'),
  );
  expect(wrangler).toHaveLength(1);
  expect(wrangler[0]!.with?.['accountId']).toBe(INPUT);
  const others = action('apply-d1-migrations').runs.steps.filter(
    (step) => !step.uses?.startsWith('cloudflare/wrangler-action@'),
  );
  for (const step of others) expect(namesIt(step.env), step.name).toBe(false);
});

it('no run: script reads it: only env and wrangler-action carry it', () => {
  const runs = [
    ...Object.values(workflow.jobs).flatMap((job) => job.steps ?? []),
    ...action('deploy-workers').runs.steps,
    ...action('check-routes').runs.steps,
  ].filter((step) => step.run !== undefined);
  expect(runs.length).toBeGreaterThan(0);
  for (const step of runs)
    expect(step.run, step.name).not.toMatch(/CLOUDFLARE_ACCOUNT_ID|CLOUDFLARE__CI_PROD__ACCOUNT_ID|cloudflare-account-id/);
});

it('deploy-workers sets it on the class guard, the deploy and the read-back alone, never on the route guard', () => {
  const steps = action('deploy-workers').runs.steps;
  const setting = [
    'Check Durable Object classes before the deploy',
    'Deploy to ${{ inputs.environment }}',
    'Read back the deployed version',
  ];
  expect(
    steps.filter((step) => step.env?.['CLOUDFLARE_ACCOUNT_ID'] === INPUT).map((step) => step.name),
  ).toEqual(setting);
  const others = steps.filter((step) => !setting.includes(step.name ?? ''));
  for (const step of others) expect(namesIt(step.env), step.name).toBe(false);
  const guards = steps.filter((step) => step.run?.includes('route-guard.mjs'));
  expect(guards).toHaveLength(2);
  for (const step of guards) expect(step.env?.['CLOUDFLARE_ACCOUNT_ID'], step.name).toBeUndefined();
});

it('check-routes sets it on the class guard alone: the route guard addresses zones', () => {
  const { inputs, runs } = action('check-routes');
  expect(inputs['cloudflare-account-id']).toMatchObject({ required: false, default: '' });
  const setting = runs.steps.filter((step) => namesIt(step.env));
  expect(setting.map((step) => step.name)).toEqual(['Check Durable Object classes']);
});
