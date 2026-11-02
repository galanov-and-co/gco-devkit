/**
 * UNIT — the Cloudflare account id reaches every step of `gco-workers-deploy.yml` that calls the API.
 *
 * Without `CLOUDFLARE_ACCOUNT_ID` wrangler finds the account from the token's own account listing, which a
 * token owned by an account (not a user) cannot read. So the reusable takes an optional
 * `CLOUDFLARE_ACCOUNT_ID` secret and hands it to each action that carries the API token; each action sets
 * it on every step that sets the token (wrangler and the route guard), and gives it to wrangler-action as
 * `accountId`, the one place wrangler-action reads it from. Unset, it is empty, and wrangler treats an
 * empty value as unset: it lists the token's accounts as before.
 */

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { describe, expect, it } from 'vitest';
import { DEVKIT_ROOT } from '../harness/devkit-root.js';

interface Step {
  name?: string;
  uses?: string;
  env?: Record<string, string>;
  with?: Record<string, unknown>;
}
interface Input {
  required?: boolean;
  default?: string;
}

const WORKFLOW = '.github/workflows/gco-workers-deploy.yml';
const ACTIONS = ['check-routes', 'deploy-workers', 'apply-d1-migrations'];
const SECRET = '${{ secrets.CLOUDFLARE_ACCOUNT_ID }}';
const INPUT = '${{ inputs.cloudflare-account-id }}';

const load = <T>(rel: string): T => parseYaml(readFileSync(path.join(DEVKIT_ROOT, rel), 'utf-8')) as T;

const workflow = load<{
  on: { workflow_call: { secrets: Record<string, { required?: boolean }> } };
  jobs: Record<string, { steps?: Step[] }>;
}>(WORKFLOW);

const action = (name: string) =>
  load<{ inputs: Record<string, Input>; runs: { steps: Step[] } }>(`.github/actions/${name}/action.yml`);

describe('gco-workers-deploy.yml', () => {
  it('declares CLOUDFLARE_ACCOUNT_ID as an optional secret', () => {
    expect(workflow.on.workflow_call.secrets['CLOUDFLARE_ACCOUNT_ID']).toEqual({ required: false });
  });

  it('passes the secret to every action it gives the API token', () => {
    const tokenSteps = Object.values(workflow.jobs)
      .flatMap((job) => job.steps ?? [])
      .filter((step) => step.with?.['cloudflare-api-token'] !== undefined);
    expect(tokenSteps.map((step) => step.uses?.replace(/^.*\/actions\/([^@]+)@.*$/, '$1')).sort()).toEqual(
      [...ACTIONS].sort(),
    );
    for (const step of tokenSteps) expect(step.with?.['cloudflare-account-id'], step.name).toBe(SECRET);
  });
});

describe.each(ACTIONS)('%s action', (name) => {
  const { inputs, runs } = action(name);

  it('takes the account id as an optional input that defaults to empty', () => {
    expect(inputs['cloudflare-account-id']).toMatchObject({ required: false, default: '' });
  });

  it('sets the account id wherever it sets the API token', () => {
    const tokenSteps = runs.steps.filter(
      (step) => step.env?.['CLOUDFLARE_API_TOKEN'] !== undefined || step.with?.['apiToken'] !== undefined,
    );
    expect(tokenSteps.length).toBeGreaterThan(0);
    for (const step of tokenSteps) {
      if (step.uses?.startsWith('cloudflare/wrangler-action@')) {
        expect(step.with?.['accountId'], step.name).toBe(INPUT);
      } else {
        expect(step.env?.['CLOUDFLARE_ACCOUNT_ID'], step.name).toBe(INPUT);
      }
    }
  });
});

it('deploy-workers sets it on the route guard, the deploy and the read-back', () => {
  const named = action('deploy-workers')
    .runs.steps.filter((step) => step.env?.['CLOUDFLARE_ACCOUNT_ID'] === INPUT)
    .map((step) => step.name);
  expect(named).toEqual([
    'Check routes before the deploy',
    'Deploy to ${{ inputs.environment }}',
    'Read back the deployed version',
    'Check routes after the deploy',
  ]);
});
