/**
 * UNIT — a Cloudflare deploy reads its configuration from the release it deploys.
 *
 * The archive comes from a GitHub Release, and `wrangler.toml`, `package.json` and
 * `pnpm-lock.yaml` come from the checkout. Before this file the two frontend deploy
 * reusables checked out whatever ref the dispatch ran on, so a production deploy of
 * `frontend-nightale-v1.6.0` used the routes on `main`. These rows pin:
 *
 * - every checkout in `gco-website-deploy-production.yml` carries `refs/tags/` and `inputs.release_tag`, the full
 *   name, which only a tag has;
 * - every checkout after `validate-inputs` in `gco-website-deploy-staging.yml` carries
 *   the tag that job resolved, in full too, and that job refuses a tag that does not exist (run
 *   against a real git remote);
 * - the same for every checkout after `validate` in `gco-workers-deploy.yml`;
 * - each deploy job declares `environment:`;
 * - the production reusable runs `gco-doctor` for production on that release before the scan, and a failure of either
 *   stops the upload;
 * - `route-change` reaches `deploy-workers` from both production paths;
 * - no composite reference other than `@v1` exists, which catches the proof-run pin
 *   commit if it is not reverted;
 * - the production site to verify: `verify-url` may carry a path, while the
 *   `config.PROD_SITE_URL` fallback stays an origin (its step is run with bash).
 */

import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEVKIT_ROOT } from '../harness/devkit-root.js';

const PRODUCTION = '.github/workflows/gco-website-deploy-production.yml';
const STAGING = '.github/workflows/gco-website-deploy-staging.yml';
const WORKERS = '.github/workflows/gco-workers-deploy.yml';
const RELEASE_STAGING = '.github/workflows/gco-release-deploy-staging.yml';

interface Step {
  id?: string;
  name?: string;
  uses?: string;
  run?: string;
  if?: string;
  env?: Record<string, unknown>;
  'continue-on-error'?: unknown;
  with?: Record<string, unknown>;
}
interface Job {
  needs?: string[];
  if?: string;
  'continue-on-error'?: unknown;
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

describe('config from the tag', () => {
  it('every checkout in the production reusable checks out inputs.release_tag', () => {
    const wf = workflow(PRODUCTION);
    const found: string[] = [];
    for (const [jobId, job] of Object.entries(wf.jobs)) {
      for (const step of checkouts(job)) {
        found.push(jobId);
        expect(step.with?.['ref'], `${PRODUCTION} job ${jobId}: checkout has no tag ref`).toBe(
          'refs/tags/${{ inputs.release_tag }}',
        );
      }
    }
    // validate-inputs, pseudo-scan and the deploy job each check out.
    expect(found).toEqual(
      expect.arrayContaining(['validate-inputs', 'pseudo-scan', 'deploy-website-production']),
    );
  });

  it.each([
    [STAGING, 'validate-inputs', 'refs/tags/${{ needs.validate-inputs.outputs.tag-name }}', 1],
    [WORKERS, 'validate', 'refs/tags/${{ needs.validate.outputs.tag }}', 3],
  ])('every checkout in %s after %s checks out the resolved tag', (rel, first, ref, expected) => {
    const later = Object.entries(workflow(rel).jobs).filter(([jobId]) => jobId !== first);
    const refs = later.flatMap(([, job]) => checkouts(job).map((step) => step.with?.['ref']));
    expect(refs).toEqual(Array(expected).fill(ref));
  });
});

describe('the checks before the production upload', () => {
  const { jobs } = workflow(PRODUCTION);
  const checks = jobs['pseudo-scan']!;
  const steps = checks.steps ?? [];
  const doctor = steps.findIndex((step) => step.run?.includes('gco-doctor'));

  it('run the doctor on the installed release, for production, before the scan', () => {
    expect(steps[doctor]).toMatchObject({
      run: 'pnpm exec gco-doctor --rule seo',
      env: { GCO_DOCTOR_PRODUCTION: 'true' },
    });
    expect(doctor).toBeGreaterThan(steps.findIndex((step) => step.run?.startsWith('pnpm install')));
    expect(doctor).toBeLessThan(steps.findIndex((step) => step.uses?.includes('/actions/pseudo-scan@')));
  });

  it('stop the upload when one fails', () => {
    expect(steps[doctor]).not.toHaveProperty('if');
    expect(steps[doctor]).not.toHaveProperty('continue-on-error');
    expect(checks).not.toHaveProperty('continue-on-error');
    const upload = jobs['deploy-website-production']!;
    expect(deployWorkersStep(upload)).toBeDefined();
    expect(upload.needs).toContain('pseudo-scan');
    expect(upload.if?.replace(/\s+/g, ' ').trim()).toBe(
      "!cancelled() && needs.check-release-exists.outputs.release-exists == 'true' && " +
        "(needs.pseudo-scan.result == 'success' || needs.pseudo-scan.result == 'skipped')",
    );
  });

  it('are switched on in a new website', () => {
    const caller = 'tools/create-gco-app/templates/.github/workflows/website/deploy-production.yml.eta';
    expect(readFileSync(path.join(DEVKIT_ROOT, caller), 'utf-8')).toMatch(/^ +enable-pseudo-scan: true$/m);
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

    // From git 2.54 a commit or push starts a detached `git maintenance run --auto` whose repack writes into
    // `.git/objects` after the command has returned, racing `afterAll`'s deletion. The global config file turns it
    // off, and reaches the origin's receive-pack, which config passed by `-c` does not.
    const globalConfig = path.join(work, 'gitconfig');
    writeFileSync(globalConfig, '[maintenance]\n\tauto = false\n');
    const git = (cwd: string, ...args: string[]) =>
      execFileSync('git', args, {
        cwd,
        stdio: 'pipe',
        env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: globalConfig },
      });
    const origin = path.join(work, 'origin.git');
    const clone = path.join(work, 'clone');
    git(work, 'init', '--bare', '-q', origin);
    git(work, 'clone', '-q', origin, clone);
    mkdirSync(path.join(clone, 'website'), { recursive: true });
    mkdirSync(path.join(clone, '.github'), { recursive: true });
    writeFileSync(
      path.join(clone, 'website/package.json'),
      JSON.stringify({ name: '@website/web', version: '1.2.0' }),
    );
    writeFileSync(
      path.join(clone, '.github/release-please-config.json'),
      JSON.stringify({ packages: { website: { component: 'web' } } }),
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
        env: { ...process.env, VERSION_INPUT: version, WEBSITE_PATH: 'website', GITHUB_OUTPUT: outFile },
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

describe('environments are declared on the deploy jobs', () => {
  it.each([
    [PRODUCTION, 'deploy-website-production', '${{ inputs.github-environment }}'],
    [STAGING, 'deploy-website-staging', '${{ inputs.github-environment }}'],
    [WORKERS, 'deploy', '${{ inputs.github-environment || inputs.environment }}'],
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

describe('route-change reaches deploy-workers', () => {
  it.each([
    [PRODUCTION, 'deploy-website-production'],
    [WORKERS, 'deploy'],
  ])('%s passes route-change through', (rel, jobId) => {
    const job = workflow(rel).jobs[jobId];
    if (job === undefined) throw new Error(`${rel}: no job ${jobId}`);
    expect(deployWorkersStep(job).with?.['route-change']).toBe('${{ inputs.route-change }}');
  });
});

describe('the route guard runs before any D1 migration', () => {
  // A refused deploy must change nothing, the database included. Strict on purpose: the check
  // has to be an earlier, unconditional step of the same job, so no `needs`/`if` reasoning can
  // let a migration run after a refusal.
  const APPLY = '/.github/actions/apply-d1-migrations@';
  const GUARD = '/.github/actions/check-routes@';

  function unguardedApplies(wf: Workflow): string[] {
    const offending: string[] = [];
    for (const [jobId, job] of Object.entries(wf.jobs)) {
      const steps = (job.steps ?? []) as (Step & { if?: unknown })[];
      steps.forEach((step, i) => {
        if (!step.uses?.includes(APPLY)) return;
        const guarded = steps
          .slice(0, i)
          .some((s) => s.uses?.includes(GUARD) === true && s.if === undefined);
        if (!guarded) offending.push(`${jobId} step ${i}`);
      });
    }
    return offending;
  }

  function workflowFiles(): string[] {
    const dir = path.join(DEVKIT_ROOT, '.github/workflows');
    return readdirSync(dir)
      .filter((f) => /\.ya?ml$/.test(f))
      .map((f) => `.github/workflows/${f}`);
  }

  it('every apply-d1-migrations step in .github/workflows follows an unconditional check-routes step', () => {
    let applies = 0;
    const offending: string[] = [];
    for (const rel of workflowFiles()) {
      const wf = workflow(rel);
      for (const job of Object.values(wf.jobs ?? {})) {
        applies += (job.steps ?? []).filter((s) => s.uses?.includes(APPLY)).length;
      }
      if (wf.jobs !== undefined) offending.push(...unguardedApplies(wf).map((o) => `${rel}: ${o}`));
    }
    expect(applies, 'the scan found no D1 migration step at all').toBeGreaterThan(0);
    expect(offending).toEqual([]);
  });

  it('the workers deploy guards with the dispatch inputs', () => {
    const job = workflow(WORKERS).jobs['migrate-d1'];
    const guard = job?.steps?.find((s) => s.uses?.includes(GUARD));
    expect(guard?.with).toMatchObject({
      'service-path': '${{ inputs.service-path }}',
      environment: '${{ inputs.environment }}',
      'route-change': '${{ inputs.route-change }}',
      'class-change': '${{ inputs.class-change }}',
    });
  });

  it('check-routes runs the guard in pre mode, unconditionally', () => {
    const action = parseYaml(
      readFileSync(path.join(DEVKIT_ROOT, '.github/actions/check-routes/action.yml'), 'utf-8'),
    ) as { runs: { steps: (Step & { if?: unknown })[] } };
    const last = action.runs.steps.at(-1);
    expect(last?.run?.split('\n')[0]).toBe('node "$GITHUB_ACTION_PATH/../deploy-workers/route-guard.mjs" pre');
    expect(action.runs.steps.filter((s) => s.if !== undefined)).toEqual([]);
  });

  it.each([
    ['no guard', [{ uses: `x${APPLY}v1` }], 'm step 0'],
    ['the guard after the apply', [{ uses: `x${APPLY}v1` }, { uses: `x${GUARD}v1` }], 'm step 0'],
    ['a conditional guard', [{ uses: `x${GUARD}v1`, if: 'false' }, { uses: `x${APPLY}v1` }], 'm step 1'],
  ])('the detector flags %s', (_label, steps, expected) => {
    expect(unguardedApplies({ jobs: { m: { steps } } })).toEqual([expected]);
  });

  it('the detector accepts a guard ahead of the apply', () => {
    const steps = [{ uses: `x${GUARD}v1` }, { uses: `x${APPLY}v1` }];
    expect(unguardedApplies({ jobs: { m: { steps } } })).toEqual([]);
  });
});

describe('no proof-run pin reaches main', () => {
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

describe('the production site to verify', () => {
  const step = (): string => {
    const run = workflow(PRODUCTION)
      .jobs['validate-inputs']?.steps?.find((s) => s.id === 'site-url')?.run;
    if (run === undefined) throw new Error('validate-inputs has no site-url step');
    return run;
  };

  function resolve(verifyUrl: string, prodSiteUrl: string): { status: number; output: string; log: string } {
    const dir = mkdtempSync(path.join(tmpdir(), 'site-url-'));
    try {
      mkdirSync(path.join(dir, 'website'));
      writeFileSync(
        path.join(dir, 'website', 'package.json'),
        JSON.stringify({ config: { PROD_SITE_URL: prodSiteUrl } }),
      );
      writeFileSync(path.join(dir, 'out'), '');
      try {
        const log = execFileSync('bash', ['-e', '-c', step()], {
          cwd: dir,
          env: { ...process.env, VERIFY_URL: verifyUrl, WEBSITE_PATH: 'website', GITHUB_OUTPUT: path.join(dir, 'out') },
          encoding: 'utf-8',
        });
        return { status: 0, output: readFileSync(path.join(dir, 'out'), 'utf-8'), log };
      } catch (error) {
        const e = error as { status: number; stdout: string };
        return { status: e.status, output: '', log: e.stdout };
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  it('verify-url may carry a path; PROD_SITE_URL is used, as an origin, only without one', () => {
    expect(resolve('https://example.com/admin/', 'https://example.com').output).toBe(
      'site-url=https://example.com/admin\n',
    );
    expect(resolve('', 'https://example.com/').output).toBe('site-url=https://example.com\n');
  });

  it('refuses a PROD_SITE_URL with a path, and a verify-url with a query, naming what takes a path', () => {
    const prod = resolve('', 'https://example.com/admin/');
    expect(prod.status).toBe(1);
    expect(prod.log).toContain('pass verify-url (an origin, or an origin and a path)');
    expect(prod.log).toContain('config.PROD_SITE_URL in website/package.json to an origin');
    const query = resolve('https://example.com/admin/?x=1', 'https://example.com');
    expect(query.status).toBe(1);
    expect(query.log).toContain('verify-url must be an origin');
  });
});

describe('a staging verify-url the verify would refuse is refused before the upload', () => {
  const cases = [
    { file: STAGING, job: 'validate-inputs', before: 'Validate deployment inputs', when: "inputs.verify-url != ''" },
    {
      file: '.github/workflows/gco-release-deploy-staging.yml',
      job: 'deploy',
      before: 'Derive release metadata',
      when: "inputs.verify-url != '' && steps.route.outputs.target == 'workers' && steps.route.outputs.frontend == 'true'",
    },
  ];

  it.each(cases)('$file', ({ file, job, before, when }) => {
    const steps = workflow(file).jobs[job]?.steps ?? [];
    const at = steps.findIndex((s) => s.name === 'Check verify-url');
    expect(at).toBeGreaterThanOrEqual(0);
    expect(steps[at + 1]?.name).toBe(before);
    const step = steps[at]!;
    expect(step.if).toBe(when);
    expect(step.env).toEqual({ VERIFY_URL: '${{ inputs.verify-url }}' });
    const check = (url: string): number | null =>
      spawnSync('bash', ['-e', '-c', step.run ?? 'exit 9'], { env: { ...process.env, VERIFY_URL: url } }).status;
    for (const url of ['https://staging.example.com', 'https://staging.example.com/admin/']) expect(check(url)).toBe(0);
    for (const url of ['staging.example.com', 'https://staging.example.com/?x=1', 'https://staging.example.com/#a'])
      expect(check(url)).toBe(1);
  });
});
