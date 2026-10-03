/**
 * UNIT — a Cloudflare deploy reads its configuration from the release it deploys.
 *
 * The archive comes from a GitHub Release, and `wrangler.toml`, `package.json` and
 * `pnpm-lock.yaml` come from the checkout. Before this file the two frontend deploy
 * reusables checked out whatever ref the dispatch ran on, so a production deploy of
 * `frontend-nightale-v1.6.0` used the routes on `main` (reusable production deploy
 * plan, D1). These rows pin:
 *
 * - every checkout in `gco-frontend-deploy-production.yml` carries `inputs.release_tag`;
 * - every checkout after `validate-inputs` in `gco-frontend-deploy-staging.yml` carries
 *   the tag that job resolved, and that job refuses a tag that does not exist (run
 *   against a real git remote);
 * - each deploy job declares `environment:` (D9);
 * - `route-change` reaches `deploy-workers` from both production paths (D2);
 * - no composite reference other than `@v1` exists, which catches the proof-run pin
 *   commit (D11) if it is not reverted.
 */

import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEVKIT_ROOT } from '../harness/devkit-root.js';

const PRODUCTION = '.github/workflows/gco-frontend-deploy-production.yml';
const STAGING = '.github/workflows/gco-frontend-deploy-staging.yml';
const WORKERS = '.github/workflows/gco-workers-deploy.yml';
const RELEASE_STAGING = '.github/workflows/gco-release-deploy-staging.yml';

interface Step {
  id?: string;
  name?: string;
  uses?: string;
  run?: string;
  with?: Record<string, unknown>;
}
interface Job {
  environment?: unknown;
  steps?: Step[];
}
interface Workflow {
  jobs: Record<string, Job>;
}

function workflow(rel: string): Workflow {
  return parseYaml(readFileSync(path.join(DEVKIT_ROOT, rel), 'utf-8')) as Workflow;
}

function checkouts(job: Job): Step[] {
  return (job.steps ?? []).filter((s) => s.uses?.startsWith('actions/checkout@'));
}

function deployWorkersStep(job: Job): Step {
  const step = (job.steps ?? []).find((s) => s.uses?.includes('/.github/actions/deploy-workers@'));
  if (step === undefined) throw new Error('job has no deploy-workers step');
  return step;
}

describe('config from the tag (D1)', () => {
  it('every checkout in the production reusable checks out inputs.release_tag', () => {
    const wf = workflow(PRODUCTION);
    const found: string[] = [];
    for (const [jobId, job] of Object.entries(wf.jobs)) {
      for (const step of checkouts(job)) {
        found.push(jobId);
        expect(step.with?.['ref'], `${PRODUCTION} job ${jobId}: checkout has no tag ref`).toBe(
          '${{ inputs.release_tag }}',
        );
      }
    }
    // validate-inputs, pseudo-scan and the deploy job each check out.
    expect(found).toEqual(
      expect.arrayContaining(['validate-inputs', 'pseudo-scan', 'deploy-frontend-production']),
    );
  });

  it('every staging checkout after validate-inputs checks out the resolved tag', () => {
    const wf = workflow(STAGING);
    let count = 0;
    for (const [jobId, job] of Object.entries(wf.jobs)) {
      if (jobId === 'validate-inputs') continue;
      for (const step of checkouts(job)) {
        count += 1;
        expect(step.with?.['ref'], `${STAGING} job ${jobId}: checkout has no tag ref`).toBe(
          '${{ needs.validate-inputs.outputs.tag-name }}',
        );
      }
    }
    expect(count).toBeGreaterThan(0);
  });
});

describe('the staging validate-inputs step refuses a tag that does not exist', () => {
  let work = '';
  let script = '';

  beforeAll(() => {
    work = mkdtempSync(path.join(tmpdir(), 'gco-staging-tag-'));
    const step = (workflow(STAGING).jobs['validate-inputs']?.steps ?? []).find(
      (s) => s.id === 'validate',
    );
    if (step?.run === undefined) throw new Error(`${STAGING}: no validate step`);
    script = step.run;

    const git = (cwd: string, ...args: string[]) =>
      execFileSync('git', args, { cwd, stdio: 'pipe', env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1' } });
    const origin = path.join(work, 'origin.git');
    const clone = path.join(work, 'clone');
    git(work, 'init', '--bare', '-q', origin);
    git(work, 'clone', '-q', origin, clone);
    mkdirSync(path.join(clone, 'frontend'), { recursive: true });
    mkdirSync(path.join(clone, '.github'), { recursive: true });
    writeFileSync(
      path.join(clone, 'frontend/package.json'),
      JSON.stringify({ name: '@frontend/web', version: '1.2.0' }),
    );
    writeFileSync(
      path.join(clone, '.github/release-please-config.json'),
      JSON.stringify({ packages: { frontend: { component: 'web' } } }),
    );
    git(clone, 'add', '-A');
    git(clone, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', 'x');
    git(clone, 'tag', 'web-v1.2.0');
    git(clone, 'push', '-q', 'origin', 'HEAD:refs/heads/main', '--tags');
  });

  afterAll(() => {
    if (work) rmSync(work, { recursive: true, force: true });
  });

  function run(version: string): { status: number; out: string; outputs: string } {
    const outFile = path.join(work, `out-${Math.random().toString(36).slice(2)}`);
    writeFileSync(outFile, '');
    try {
      const out = execFileSync('bash', ['-e', '-c', script], {
        cwd: path.join(work, 'clone'),
        encoding: 'utf-8',
        env: { ...process.env, VERSION_INPUT: version, FRONTEND_PATH: 'frontend', GITHUB_OUTPUT: outFile },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      return { status: 0, out, outputs: readFileSync(outFile, 'utf-8') };
    } catch (error) {
      const e = error as { status?: number; stdout?: string; stderr?: string };
      if (typeof e.status !== 'number') throw error;
      return {
        status: e.status,
        out: `${e.stdout ?? ''}${e.stderr ?? ''}`,
        outputs: readFileSync(outFile, 'utf-8'),
      };
    }
  }

  it('accepts a version whose tag exists', () => {
    const r = run('1.2.0');
    expect(r.status, r.out).toBe(0);
    expect(r.outputs).toContain('tag-name=web-v1.2.0');
  });

  it('refuses a version whose tag does not exist', () => {
    const r = run('9.9.9');
    expect(r.status, r.out).not.toBe(0);
    expect(r.out).toContain('web-v9.9.9');
    expect(r.outputs).not.toContain('tag-name=');
  });
});

describe('environments are declared on the deploy jobs (D9)', () => {
  it.each([
    [PRODUCTION, 'deploy-frontend-production', 'production'],
    [STAGING, 'deploy-frontend-staging', 'staging'],
    [WORKERS, 'deploy', '${{ inputs.environment }}'],
    [RELEASE_STAGING, 'deploy', '${{ inputs.environment }}'],
  ])('%s job %s declares environment %s', (rel, jobId, expected) => {
    expect(workflow(rel).jobs[jobId]?.environment).toBe(expected);
  });

  it('no reusable still calls the environment a free-plan label', () => {
    for (const rel of [PRODUCTION, STAGING, WORKERS, RELEASE_STAGING]) {
      const text = readFileSync(path.join(DEVKIT_ROOT, rel), 'utf-8');
      expect(text, rel).not.toMatch(/free plan/i);
    }
  });
});

describe('route-change reaches deploy-workers (D2)', () => {
  it.each([
    [PRODUCTION, 'deploy-frontend-production'],
    [WORKERS, 'deploy'],
  ])('%s passes route-change through', (rel, jobId) => {
    const job = workflow(rel).jobs[jobId];
    if (job === undefined) throw new Error(`${rel}: no job ${jobId}`);
    expect(deployWorkersStep(job).with?.['route-change']).toBe('${{ inputs.route-change }}');
  });
});

describe('no proof-run pin reaches main (D11)', () => {
  function files(dir: string): string[] {
    const out: string[] = [];
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name !== 'node_modules') out.push(...files(full));
      } else if (/\.ya?ml$/.test(entry.name)) {
        out.push(full);
      }
    }
    return out;
  }

  const REF = /galanov-and-co\/gco-devkit\/\.github\/actions\/[A-Za-z0-9_.-]+@([^\s'"]+)/g;

  it('every composite reference in .github is @v1', () => {
    const offending: string[] = [];
    let seen = 0;
    for (const file of files(path.join(DEVKIT_ROOT, '.github'))) {
      for (const match of readFileSync(file, 'utf-8').matchAll(REF)) {
        seen += 1;
        if (match[1] !== 'v1') offending.push(`${path.relative(DEVKIT_ROOT, file)}: ${match[0]}`);
      }
    }
    expect(seen, 'the scan found no composite reference at all').toBeGreaterThan(10);
    expect(offending).toEqual([]);
  });

  it('the detector flags a sha pin', () => {
    const pinned = 'uses: galanov-and-co/gco-devkit/.github/actions/deploy-workers@0123abc';
    expect([...pinned.matchAll(REF)].map((m) => m[1])).toEqual(['0123abc']);
  });
});
