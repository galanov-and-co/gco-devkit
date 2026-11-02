/**
 * UNIT — the Cloudflare account id reaches every wrangler step of `gco-workers-deploy.yml`, and only those.
 *
 * Without `CLOUDFLARE_ACCOUNT_ID` wrangler has to look the account up; Cloudflare documents the variable with
 * account-owned tokens. So the reusable takes an optional `CLOUDFLARE_ACCOUNT_ID` secret and hands it to the two
 * actions that run wrangler against the API: `deploy-workers` sets it on the deploy and the read-back, and
 * `apply-d1-migrations` gives it to wrangler-action as `accountId`, the one place wrangler-action reads it from.
 * The route guard addresses zones, never the account, so neither guard step nor `check-routes` takes it. Unset,
 * the value is empty, and wrangler treats an empty value as unset.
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
const TAKERS = ['apply-d1-migrations', 'deploy-workers'];
const SECRET = '${{ secrets.CLOUDFLARE_ACCOUNT_ID }}';
const INPUT = '${{ inputs.cloudflare-account-id }}';

const load = <T>(rel: string): T => parseYaml(readFileSync(path.join(DEVKIT_ROOT, rel), 'utf-8')) as T;

const workflow = load<{
  on: { workflow_call: { secrets: Record<string, { required?: boolean }> } };
  jobs: Record<string, { steps?: Step[] }>;
}>(WORKFLOW);

const action = (name: string) =>
  load<{ inputs: Record<string, Input>; runs: { steps: Step[] } }>(`.github/actions/${name}/action.yml`);

const actionOf = (step: Step) => step.uses?.replace(/^.*\/actions\/([^@]+)@.*$/, '$1');

describe('gco-workers-deploy.yml', () => {
  it('declares CLOUDFLARE_ACCOUNT_ID as an optional secret', () => {
    expect(workflow.on.workflow_call.secrets['CLOUDFLARE_ACCOUNT_ID']).toEqual({ required: false });
  });

  it('passes the secret to the actions that run wrangler, and to no other', () => {
    const steps = Object.values(workflow.jobs).flatMap((job) => job.steps ?? []);
    const given = steps.filter((step) => step.with?.['cloudflare-account-id'] !== undefined);
    expect(given.map(actionOf).sort()).toEqual(TAKERS);
    for (const step of given) expect(step.with?.['cloudflare-account-id'], step.name).toBe(SECRET);
  });
});

describe.each(TAKERS)('%s action', (name) => {
  it('takes the account id as an optional input that defaults to empty', () => {
    expect(action(name).inputs['cloudflare-account-id']).toMatchObject({ required: false, default: '' });
  });
});

it('apply-d1-migrations gives it to wrangler-action as accountId', () => {
  const wrangler = action('apply-d1-migrations').runs.steps.filter((step) =>
    step.uses?.startsWith('cloudflare/wrangler-action@'),
  );
  expect(wrangler).toHaveLength(1);
  expect(wrangler[0]!.with?.['accountId']).toBe(INPUT);
});

it('deploy-workers sets it on the deploy and the read-back alone, never on the route guard', () => {
  const steps = action('deploy-workers').runs.steps;
  expect(steps.filter((step) => step.env?.['CLOUDFLARE_ACCOUNT_ID'] === INPUT).map((step) => step.name)).toEqual([
    'Deploy to ${{ inputs.environment }}',
    'Read back the deployed version',
  ]);
  const guards = steps.filter((step) => step.run?.includes('route-guard.mjs'));
  expect(guards).toHaveLength(2);
  for (const step of guards) expect(step.env?.['CLOUDFLARE_ACCOUNT_ID'], step.name).toBeUndefined();
});

it('check-routes neither takes nor sets it: the route guard addresses zones', () => {
  const { inputs, runs } = action('check-routes');
  expect(inputs['cloudflare-account-id']).toBeUndefined();
  for (const step of runs.steps) expect(step.env?.['CLOUDFLARE_ACCOUNT_ID'], step.name).toBeUndefined();
});
