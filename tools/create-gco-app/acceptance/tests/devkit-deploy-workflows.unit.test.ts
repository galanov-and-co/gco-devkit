/**
 * UNIT — the deploy workflows' shape (hub host plan Phase 41, 41.1): the shared staging and production
 * reusables, the `deploy` action they call, and the scaffolded callers.
 *
 * The red cases each block exists for: a staging deploy that moves `prod`, or a second workflow that does; the
 * docker route still on `deploy-docker`'s SSH path; a caller that stops passing `vps-host` breaking on a
 * removed input; a caller that does not grant `id-token: write`, so the action can mint no token; the staging
 * deploy still a job of `release.yml`, so a red staging reds the release and alerts production; a hub name,
 * a per-hub secret or an `app` input in a workflow, where the environment alone must say where a deploy goes.
 */

import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { beforeAll, describe, expect, it } from 'vitest';

import { renderTemplate } from '../../src/engine/template.js';
import { fixtureContext } from '../../src/engine/template-fixture.js';
import { DEVKIT_ROOT, PACKAGE_ROOT } from '../harness/devkit-root.js';

interface Step {
  readonly name?: string;
  readonly id?: string;
  readonly if?: string;
  readonly uses?: string;
  readonly run?: string;
  readonly with?: Record<string, unknown>;
  readonly env?: Record<string, unknown>;
}

interface Job {
  readonly uses?: string;
  readonly environment?: unknown;
  readonly permissions?: Record<string, string>;
  readonly with?: Record<string, unknown>;
  readonly secrets?: unknown;
  readonly needs?: unknown;
  readonly steps?: readonly Step[];
}

interface Workflow {
  readonly on: Record<string, { inputs?: Record<string, { required?: boolean }> } | null>;
  readonly permissions?: Record<string, string> | Record<string, never>;
  readonly concurrency?: { group?: string; 'cancel-in-progress'?: boolean };
  readonly jobs: Record<string, Job>;
}

const WORKFLOWS = path.join(DEVKIT_ROOT, '.github', 'workflows');
const TEMPLATES = path.join(PACKAGE_ROOT, 'templates', '.github', 'workflows');
const STAGING = 'gco-release-deploy-staging.yml';
const PRODUCTION = 'gco-release-deploy-production.yml';
const DEPLOY_ACTION = 'galanov-and-co/gco-devkit/.github/actions/deploy@v1';

/** A command that points a `prod` tag at an image. */
const MOVES_PROD = /(imagetools create|docker (image )?tag|crane (tag|copy)|skopeo copy|oras tag)[^\n]*[:\s]prod\b/;

/** A hub's name, a door's hostname, or a per-hub door secret. */
const NAMES_A_HUB = /gco-home-hub|\bhub-[0-9]|svc-deploy-(prod|stg)|DEPLOY_DOOR__CI_/;

async function workflow(file: string): Promise<{ raw: string; parsed: Workflow }> {
  const raw = await readFile(path.join(WORKFLOWS, file), 'utf8');
  return { raw, parsed: parseYaml(raw) as Workflow };
}

async function rendered(template: string): Promise<{ raw: string; parsed: Workflow }> {
  const raw = await renderTemplate(path.join(TEMPLATES, template), {
    ...fixtureContext,
    components: [
      { name: 'web', type: 'frontend', path: 'frontend/web' },
      { name: 'api', type: 'go', path: 'server/api' },
      { name: 'app', type: 'mobile', path: 'mobile/app' },
    ],
    databases: [],
  });
  return { raw, parsed: parseYaml(raw) as Workflow };
}

async function filesUnder(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });
  return entries
    .filter((e) => e.isFile() && /\.ya?ml(\.eta)?$/.test(e.name))
    .map((e) => path.join(e.parentPath, e.name));
}

describe('only the production deploy moves `prod`', () => {
  it('is the one workflow, devkit or template, with a command that moves `prod`', async () => {
    const files = [...(await filesUnder(WORKFLOWS)), ...(await filesUnder(TEMPLATES))];
    expect(files.length, 'no workflows were read').toBeGreaterThan(20);
    const movers: string[] = [];
    for (const file of files) {
      if (MOVES_PROD.test(await readFile(file, 'utf8'))) movers.push(path.relative(DEVKIT_ROOT, file));
    }
    expect(movers).toEqual([path.join('.github', 'workflows', PRODUCTION)]);
  });

  it('moves it only after the deploy step, which fails the job on any outcome but succeeded', async () => {
    const { parsed } = await workflow(PRODUCTION);
    const steps = parsed.jobs['deploy']?.steps ?? [];
    const deployAt = steps.findIndex((s) => s.uses === DEPLOY_ACTION);
    const moveAt = steps.findIndex((s) => MOVES_PROD.test(s.run ?? ''));
    expect(deployAt).toBeGreaterThanOrEqual(0);
    expect(moveAt).toBeGreaterThan(deployAt);
    // No step between them, nor the move itself, runs past a failure.
    for (const step of steps.slice(deployAt, moveAt + 1)) expect(step.if).toBeUndefined();
  });

  it('negative — the pattern sees a staging move written each way', () => {
    expect(MOVES_PROD.test('docker buildx imagetools create --tag "$repository:prod" "$image"')).toBe(true);
    expect(MOVES_PROD.test('docker tag "$image" "$repository:prod"')).toBe(true);
    expect(MOVES_PROD.test('crane tag "$image" prod')).toBe(true);
    expect(MOVES_PROD.test('environment: prod')).toBe(false);
  });
});

describe('the staging reusable deploys the docker route through the deploy action', () => {
  let staging: Workflow;
  beforeAll(async () => {
    staging = (await workflow(STAGING)).parsed;
  });

  it('sends the set through the deploy action, never through deploy-docker', () => {
    const steps = Object.values(staging.jobs).flatMap((j) => j.steps ?? []);
    expect(steps.filter((s) => s.uses?.includes('/actions/deploy-docker'))).toEqual([]);
    const deploy = steps.find((s) => s.uses === DEPLOY_ACTION);
    expect(deploy?.if).toBe("steps.route.outputs.target == 'docker'");
    expect(deploy?.with).toMatchObject({
      door: '${{ vars.GCO_DEPLOY_DOOR }}',
      tenant: '${{ vars.GCO_APP }}',
      'access-client-id': "${{ secrets[format('{0}__CLIENT_ID', vars.GCO_DEPLOY_SECRETS)] }}",
      'access-client-secret': "${{ secrets[format('{0}__CLIENT_SECRET', vars.GCO_DEPLOY_SECRETS)] }}",
    });
  });

  it('checks out the release commit its caller passes', () => {
    const checkout = (staging.jobs['deploy']?.steps ?? []).find((s) => s.uses?.startsWith('actions/checkout@'));
    expect(checkout?.with).toEqual({ ref: '${{ inputs.sha }}' });
  });

  it('still declares `vps-host`, optional, so a caller passing it keeps working', () => {
    const inputs = staging.on['workflow_call']?.inputs ?? {};
    expect(inputs).toHaveProperty('vps-host');
    expect(inputs['vps-host']?.required).not.toBe(true);
  });

  it('asks for `id-token: write`', () => {
    expect(staging.permissions).toMatchObject({ 'id-token': 'write' });
  });
});

describe('the production reusable', () => {
  let production: { raw: string; parsed: Workflow };
  beforeAll(async () => {
    production = await workflow(PRODUCTION);
  });

  it('takes a release tag and nothing else: no `app`, no hub', () => {
    expect(Object.keys(production.parsed.on['workflow_call']?.inputs ?? {})).toEqual(['tag']);
    expect(production.raw).not.toMatch(NAMES_A_HUB);
  });

  it('reads the door, the tenant and the door token from environment `prod`', () => {
    const deploy = production.parsed.jobs['deploy'];
    expect(deploy?.environment).toBe('prod');
    const step = deploy?.steps?.find((s) => s.uses === DEPLOY_ACTION);
    expect(step?.with).toMatchObject({
      tag: '${{ inputs.tag }}',
      images: '${{ needs.resolve.outputs.images }}',
      door: '${{ vars.GCO_DEPLOY_DOOR }}',
      tenant: '${{ vars.GCO_APP }}',
      'access-client-id': "${{ secrets[format('{0}__CLIENT_ID', vars.GCO_DEPLOY_SECRETS)] }}",
      'access-client-secret': "${{ secrets[format('{0}__CLIENT_SECRET', vars.GCO_DEPLOY_SECRETS)] }}",
    });
  });

  it('resolves the tag in a job with no environment and no door, before the deploy job', () => {
    const resolve = production.parsed.jobs['resolve'];
    expect(resolve?.environment).toBeUndefined();
    expect(resolve?.steps?.find((s) => s.uses === DEPLOY_ACTION)?.with).toEqual({
      mode: 'resolve',
      tag: '${{ inputs.tag }}',
    });
    expect(production.parsed.jobs['deploy']?.needs).toBe('resolve');
  });

  it('runs one production deploy of an app at a time, never cancelled', () => {
    expect(production.parsed.concurrency?.['cancel-in-progress']).toBe(false);
    expect(production.parsed.concurrency?.group).toContain('github.repository');
  });
});

describe('the scaffolded callers', () => {
  it('release.yml dispatches the staging deploy and calls no staging reusable', async () => {
    const { parsed } = await rendered('common/release.yml.eta');
    for (const job of Object.values(parsed.jobs)) expect(job.uses ?? '').not.toContain(STAGING);
    const dispatch = parsed.jobs['deploy-staging'];
    expect(dispatch?.permissions).toEqual({ actions: 'write' });
    expect(dispatch?.steps?.some((s) => /gh workflow run deploy-staging\.yml\b/.test(s.run ?? ''))).toBe(true);
  });

  it('deploy-staging.yml is its own workflow, labelled for the staging alert channel', async () => {
    const { raw, parsed } = await rendered('common/deploy-staging.yml.eta');
    expect(raw).toMatch(/^# gco-alert-env: stg$/m);
    expect(Object.keys(parsed.on)).toEqual(['workflow_dispatch']);
    expect(parsed.permissions).toEqual({});
    const deploy = parsed.jobs['deploy'];
    expect(deploy?.uses).toBe(`galanov-and-co/gco-devkit/.github/workflows/${STAGING}@v1`);
    // A job's permissions replace the workflow's: every scope the reusable needs, `id-token` included.
    expect(deploy?.permissions).toEqual({ contents: 'read', packages: 'read', 'id-token': 'write' });
    // The release commit, not `main`'s tip at dispatch time.
    expect(deploy?.with).toMatchObject({ sha: '${{ inputs.sha }}', 'vps-host': '${{ vars.STAGING_VPS_HOST }}' });
    expect(deploy?.secrets).toBe('inherit');
  });

  it('the production caller grants exactly what the reusable needs and names no hub', async () => {
    const { raw, parsed } = await rendered('go/deploy.yml.eta');
    expect(parsed.permissions).toEqual({ contents: 'read', packages: 'write', 'id-token': 'write' });
    expect(parsed.jobs['deploy']?.uses).toBe(`galanov-and-co/gco-devkit/.github/workflows/${PRODUCTION}@v1`);
    expect(parsed.jobs['deploy']?.with).toEqual({ tag: '${{ inputs.version }}' });
    expect(raw).not.toMatch(NAMES_A_HUB);
  });

  it('no template calls the SSH deploy reusable', async () => {
    const callers: string[] = [];
    for (const file of await filesUnder(TEMPLATES)) {
      if ((await readFile(file, 'utf8')).includes('gco-go-deploy.yml')) callers.push(file);
    }
    expect(callers).toEqual([]);
  });
});
