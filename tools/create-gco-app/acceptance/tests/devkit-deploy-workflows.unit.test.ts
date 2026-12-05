/**
 * UNIT — the deploy workflows' shape (hub host plan Phase 41, 41.1): the shared staging and production
 * reusables, the `deploy` action they call, and the scaffolded callers.
 *
 * The red cases each block exists for: a staging deploy that moves `prod`, or a second workflow that does; the
 * docker route off the `deploy` action, or the retired SSH path's `vps-host` input or `DEPLOY_SSH_KEY` secret
 * still declared; a caller that does not grant `id-token: write`, so the action can mint no token; the staging
 * deploy still a job of `release.yml`, so a red staging reds the release and alerts production; a hub name,
 * a per-hub secret or an `app` input in a workflow, where the environment alone must say where a deploy goes.
 */

import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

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
  readonly env?: Record<string, unknown>;
  readonly environment?: unknown;
  readonly permissions?: Record<string, string>;
  readonly with?: Record<string, unknown>;
  readonly secrets?: unknown;
  readonly needs?: unknown;
  readonly steps?: readonly Step[];
}

interface Workflow {
  readonly on: Record<
    string,
    { inputs?: Record<string, { required?: boolean }>; secrets?: Record<string, unknown> } | null
  >;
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
const MOVES_PROD =
  /(imagetools create|docker (image )?tag|crane (tag|copy)|skopeo copy|oras tag)[^\n]*[:\s]prod\b/;

/** A hub's name, a door's hostname, or a per-hub door secret. */
const NAMES_A_HUB = /gco-home-hub|\bhub-[0-9]|svc-deploy-(prod|stg)|DEPLOY_DOOR__CI_/;

async function workflow(file: string): Promise<{ raw: string; parsed: Workflow }> {
  const raw = await readFile(path.join(WORKFLOWS, file), 'utf8');
  return { raw, parsed: parseYaml(raw) as Workflow };
}

async function rendered(
  template: string,
  databases: typeof fixtureContext.databases = [],
): Promise<{ raw: string; parsed: Workflow }> {
  const raw = await renderTemplate(path.join(TEMPLATES, template), {
    ...fixtureContext,
    components: [
      { name: 'web', type: 'website', path: 'website/web' },
      { name: 'api', type: 'go', path: 'server/api' },
      { name: 'app', type: 'mobile', path: 'mobile/app' },
    ],
    databases,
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
      if (MOVES_PROD.test(await readFile(file, 'utf8')))
        movers.push(path.relative(DEVKIT_ROOT, file));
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
    expect(
      MOVES_PROD.test('docker buildx imagetools create --tag "$repository:prod" "$image"'),
    ).toBe(true);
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

  it('sends the set through the deploy action', () => {
    const steps = Object.values(staging.jobs).flatMap((j) => j.steps ?? []);
    const deploy = steps.find((s) => s.uses === DEPLOY_ACTION);
    expect(deploy?.if).toBe("steps.route.outputs.target == 'docker'");
    expect(deploy?.with).toMatchObject({
      door: '${{ vars.GCO_DEPLOY_DOOR }}',
      tenant: '${{ vars.GCO_APP }}',
      'access-client-id': "${{ secrets[format('{0}__CLIENT_ID', vars.GCO_DEPLOY_SECRETS)] }}",
      'access-client-secret':
        "${{ secrets[format('{0}__CLIENT_SECRET', vars.GCO_DEPLOY_SECRETS)] }}",
    });
  });

  it('checks out the release commit its caller passes', () => {
    const checkout = (staging.jobs['deploy']?.steps ?? []).find((s) =>
      s.uses?.startsWith('actions/checkout@'),
    );
    expect(checkout?.with).toEqual({ ref: '${{ inputs.sha }}' });
  });

  it('deploys workers and websites to wrangler env `staging` from GitHub environment `stg`', () => {
    const job = staging.jobs['deploy'];
    expect(job?.environment).toBe('${{ inputs.environment }}');
    expect(job?.env?.['WRANGLER_ENV']).toBe(
      "${{ inputs.environment == 'stg' && 'staging' || inputs.environment }}",
    );
    // Every step that takes a wrangler env reads the one mapping, never the GitHub environment itself.
    const takesEnv = (job?.steps ?? []).filter((s) => s.with && 'environment' in s.with);
    expect(takesEnv.map((s) => s.uses?.replace(/^.*\/actions\/|@v1$/g, ''))).toEqual([
      'deploy-workers',
      'verify-deployment',
    ]);
    for (const step of takesEnv) expect(step.with?.['environment']).toBe('${{ env.WRANGLER_ENV }}');
  });

  describe('refuses a passed commit that main does not contain', () => {
    // The step's own script, run against a real repository: an origin with `main` and an unmerged branch,
    // and a checkout of the passed commit alone, as actions/checkout makes it.
    let script: string;
    let shapeScript: string;
    let root: string;
    // From git 2.54 a commit or fetch starts a detached `git maintenance run --auto` whose repack writes into
    // `.git/objects` after the command has returned, racing `afterAll`'s deletion. Off for every git here and in the
    // steps; config passed this way does not reach the `file://` origin's upload-pack, which starts none.
    const noAutoMaintenance = { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'maintenance.auto', GIT_CONFIG_VALUE_0: 'false' };
    const git = (cwd: string, ...args: string[]): string => {
      const r = spawnSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, ...noAutoMaintenance } });
      if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
      return r.stdout.trim();
    };
    const commits: Record<string, string> = {};

    beforeAll(async () => {
      const steps = staging.jobs['deploy']?.steps ?? [];
      const checkout = steps.findIndex((s) => s.uses?.startsWith('actions/checkout@'));
      const shape = steps.findIndex((s) => s.name === 'Refuse a sha that is not a full commit id');
      const at = steps.findIndex((s) => s.name === 'Refuse a commit that is not on main');
      expect(shape).toBe(checkout - 1);
      expect(at).toBe(checkout + 1);
      for (const i of [shape, at]) {
        expect(steps[i]?.if).toBe("inputs.sha != ''");
        expect(steps[i]?.env).toEqual({ SHA: '${{ inputs.sha }}' });
      }
      shapeScript = steps[shape]?.run ?? '';
      script = steps[at]?.run ?? '';

      root = await mkdtemp(path.join(tmpdir(), 'staging-sha-'));
      const origin = path.join(root, 'origin');
      git(root, 'init', '--quiet', '--initial-branch=main', origin);
      git(origin, 'config', 'uploadpack.allowAnySHA1InWant', 'true');
      const commit = (name: string): string => {
        git(
          origin,
          '-c',
          'user.name=t',
          '-c',
          'user.email=t@t',
          'commit',
          '--quiet',
          '--allow-empty',
          '-m',
          name,
        );
        return git(origin, 'rev-parse', 'HEAD');
      };
      commits['older'] = commit('older');
      commits['release'] = commit('release');
      git(origin, 'checkout', '--quiet', '-b', 'unmerged');
      commits['unmerged'] = commit('unmerged');
      git(origin, 'checkout', '--quiet', 'main');
    });

    const bash = (
      body: string,
      cwd: string,
      sha: string,
    ): { status: number | null; out: string } => {
      const r = spawnSync('bash', ['-e', '-c', body], {
        cwd,
        encoding: 'utf8',
        env: { ...process.env, ...noAutoMaintenance, SHA: sha },
      });
      return { status: r.status, out: r.stdout + r.stderr };
    };

    /** Both steps around a checkout of the passed commit alone, as actions/checkout makes it. */
    const run = (sha: string): { status: number | null; out: string } => {
      const shaped = bash(shapeScript, root, sha);
      if (shaped.status !== 0) return shaped;
      const work = path.join(root, `work-${sha}`);
      git(root, 'init', '--quiet', work);
      git(work, 'remote', 'add', 'origin', `file://${path.join(root, 'origin')}`);
      git(work, 'fetch', '--quiet', '--depth=1', 'origin', sha);
      git(work, 'checkout', '--quiet', '--detach', 'FETCH_HEAD');
      return bash(script, work, sha);
    };

    it("passes main's tip and a commit main moved past", () => {
      expect(run(commits['release'] ?? '').status).toBe(0);
      expect(run(commits['older'] ?? '').status).toBe(0);
    });

    it("refuses an unmerged branch's commit", () => {
      const r = run(commits['unmerged'] ?? '');
      expect(r.status).toBe(1);
      expect(r.out).toContain('is not on main');
    });

    it('refuses a short sha before checkout', () => {
      const r = run((commits['release'] ?? '').slice(0, 12));
      expect(r.status).toBe(1);
      expect(r.out).toContain('sha must be a full 40-character commit id');
    });

    it('refuses a branch named `origin/main` at an unmerged commit', () => {
      // As actions/checkout makes it for a ref: a local branch `origin/main` at the unmerged commit, which
      // shadows the remote-tracking ref for a short name. The name never passes the shape check; the ancestry
      // check, run on its own, still refuses the commit checked out.
      expect(bash(shapeScript, root, 'origin/main').status).toBe(1);
      const work = path.join(root, 'work-shadow');
      git(root, 'init', '--quiet', work);
      git(work, 'remote', 'add', 'origin', `file://${path.join(root, 'origin')}`);
      git(work, 'fetch', '--quiet', '--depth=1', 'origin', commits['unmerged'] ?? '');
      git(work, 'checkout', '--quiet', '-B', 'origin/main', 'FETCH_HEAD');
      const r = bash(script, work, 'origin/main');
      expect(r.status).toBe(1);
      expect(r.out).toContain('is not on main');
    });

    afterAll(async () => {
      await rm(root, { recursive: true, force: true });
    });
  });

  it('declares no `vps-host` input and no `DEPLOY_SSH_KEY` secret: the SSH path is gone', () => {
    const call = staging.on['workflow_call'];
    // Read, not vacuous: the inputs and secrets it does declare are there.
    expect(call?.inputs).toHaveProperty('service-path');
    expect(call?.secrets).toHaveProperty('CLOUDFLARE__CI__WORKERS_RW_TOKEN');
    expect(call?.secrets).not.toHaveProperty('CLOUDFLARE_API_TOKEN');
    expect(call?.inputs).not.toHaveProperty('vps-host');
    expect(call?.secrets).not.toHaveProperty('DEPLOY_SSH_KEY');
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
      'access-client-secret':
        "${{ secrets[format('{0}__CLIENT_SECRET', vars.GCO_DEPLOY_SECRETS)] }}",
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
    expect(
      dispatch?.steps?.some((s) => /gh workflow run deploy-staging\.yml\b/.test(s.run ?? '')),
    ).toBe(true);
  });

  it('deploy-staging.yml is its own workflow, labelled for the staging alert channel', async () => {
    const { raw, parsed } = await rendered('common/deploy-staging.yml.eta');
    expect(raw).toMatch(/^# gco-alert-env: stg$/m);
    expect(Object.keys(parsed.on)).toEqual(['workflow_dispatch']);
    expect(parsed.permissions).toEqual({});
    const deploy = parsed.jobs['deploy'];
    expect(deploy?.uses).toBe(`galanov-and-co/gco-devkit/.github/workflows/${STAGING}@v1`);
    // A job's permissions replace the workflow's: every scope the reusable needs, `id-token` included.
    expect(deploy?.permissions).toEqual({
      contents: 'read',
      packages: 'read',
      'id-token': 'write',
    });
    // The release commit, not `main`'s tip at dispatch time.
    expect(deploy?.with).toMatchObject({ sha: '${{ inputs.sha }}' });
    // The reusable declares no `vps-host`, and an unknown input fails the caller's run.
    expect(deploy?.with).not.toHaveProperty('vps-host');
    // GitHub environment `stg`: the deploy door's variables and secrets live there alone.
    expect(deploy?.with?.['environment']).toBe('stg');
    expect(deploy?.secrets).toBe('inherit');
  });

  it('the D1 staging migrations run in GitHub environment `stg` against wrangler env `staging`', async () => {
    const { parsed } = await rendered('common/release.yml.eta', [
      { name: 'core', type: 'd1', path: 'databases/core', schemas: [] },
    ]);
    const migrate = parsed.jobs['migrate-d1-staging'];
    expect(migrate?.environment).toBe('stg');
    const apply = (migrate?.steps ?? []).filter((s) =>
      s.uses?.includes('/actions/apply-d1-migrations@'),
    );
    expect(apply).toHaveLength(1);
    expect(apply[0]?.with?.['environment']).toBe('staging');
  });

  it('the production caller grants exactly what the reusable needs and names no hub', async () => {
    const { raw, parsed } = await rendered('go/deploy.yml.eta');
    expect(parsed.permissions).toEqual({
      contents: 'read',
      packages: 'write',
      'id-token': 'write',
    });
    expect(parsed.jobs['deploy']?.uses).toBe(
      `galanov-and-co/gco-devkit/.github/workflows/${PRODUCTION}@v1`,
    );
    expect(parsed.jobs['deploy']?.with).toEqual({ tag: '${{ inputs.version }}' });
    expect(raw).not.toMatch(NAMES_A_HUB);
  });
});
