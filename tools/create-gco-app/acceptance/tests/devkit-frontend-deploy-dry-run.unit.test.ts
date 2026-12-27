/**
 * UNIT — `gco-website-ci.yml#deploy_dry_run` runs the deploy step the way a release deploy
 * runs it: a checkout with nothing installed, no package token, and wrangler's dry run.
 *
 * The job proves a Worker deploys from a checkout with no install, so each of its three
 * conditions is held here: no step installs, `GH_PACKAGES_TOKEN` is blanked, and
 * `deploy-workers` gets `dry-run: 'true'` (anything else would deploy). Every later step waits
 * on the config step. That step's script is then run with `bash -e`, as GitHub runs it, against
 * frontends that chose no mode, static, and SSR without cloudflare.config.ts (dry-run: deploy-workers refuses a
 * Wrangler SSR build there, as at a deploy). The mode fixtures go through the template's own
 * `parseFrontendMode` too.
 */

import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parse as parseYaml } from 'yaml';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEVKIT_ROOT } from '../harness/devkit-root.js';

const WORKFLOW = path.join(DEVKIT_ROOT, '.github/workflows/gco-website-ci.yml');
const MODE_RULE = path.join(
  DEVKIT_ROOT,
  'tools/create-gco-app/templates/components/website/scripts/frontend-mode.ts',
);

/**
 * The template's own `parseFrontendMode`, run by node as the template ships it. This vitest project (scaffolder)
 * cannot import it: the frontend template's tsconfig extends `astro/tsconfigs/strict`, which devkit does not install.
 */
function parseFrontendMode(source: string): string {
  const code =
    'const { parseFrontendMode } = await import(process.argv[1]);' +
    'process.stdout.write(parseFrontendMode(process.argv[2]));';
  return execFileSync(
    process.execPath,
    ['--input-type=module', '-e', code, pathToFileURL(MODE_RULE).href, source],
    { encoding: 'utf-8' },
  );
}

interface Step {
  id?: string;
  name?: string;
  uses?: string;
  if?: string;
  run?: string;
  with?: Record<string, unknown>;
}

interface Job {
  name?: string;
  strategy?: { matrix?: Record<string, unknown> };
  env?: Record<string, unknown>;
  steps: Step[];
}

function job(): Job {
  const workflow = parseYaml(readFileSync(WORKFLOW, 'utf-8')) as { jobs: Record<string, Job> };
  const found = workflow.jobs['deploy_dry_run'];
  if (found === undefined) throw new Error(`${WORKFLOW}: no deploy_dry_run job`);
  return found;
}

/** The other jobs install with `setup-node-pnpm` and `pnpm install`; any package manager counts, flags before the verb too. */
const INSTALLS = /\b(pnpm|npm|yarn)\b[^\n]*\s(install|i|ci|add)\b/;

describe('deploy_dry_run', () => {
  // GitHub appends the matrix value to a name without one, and shows an expression raw on a run cancelled early.
  it('is named without an expression, over the two environments', () => {
    expect(job().name).toBe('Deploy Dry Run');
    expect(job().strategy?.matrix).toEqual({ environment: ['staging', 'production'] });
  });

  it('has no step that installs packages', () => {
    const installing = job().steps.filter(
      (step) => step.uses?.includes('setup-node-pnpm') === true || INSTALLS.test(step.run ?? ''),
    );
    expect(installing.map((step) => step.name)).toEqual([]);
  });

  it('blanks the package token the workflow sets for every job', () => {
    expect(job().env?.['GH_PACKAGES_TOKEN']).toBe('');
  });

  it('runs every step after the config step only when it found something to dry-run', () => {
    const steps = job().steps;
    const after = steps.slice(steps.findIndex((step) => step.id === 'config') + 1);
    expect(after.length).toBeGreaterThan(0);
    for (const step of after) {
      expect(step.if, step.name).toBe("steps.config.outputs.dry-run == 'true'");
    }
  });

  it("passes dry-run 'true' to deploy-workers", () => {
    const deploys = job().steps.filter((step) => step.uses?.includes('/actions/deploy-workers@'));
    expect(deploys).toHaveLength(1);
    expect(deploys[0]?.with?.['dry-run']).toBe('true');
  });
});

describe('deploy_dry_run config step', () => {
  let work = '';
  beforeAll(() => {
    work = mkdtempSync(path.join(tmpdir(), 'gco-deploy-dry-run-'));
  });
  afterAll(() => {
    if (work) rmSync(work, { recursive: true, force: true });
  });

  /** The template's mode file (`src/config/frontend-mode.ts`), as `pnpm mode:<mode>` writes it. */
  const MODE_LINE = {
    static: "export { modeConfig } from './modes/static.ts';\n",
    ssr: "export { modeConfig } from './modes/ssr-workers.ts';\n",
  };

  it("reads each fixture as the template's own mode rule does", () => {
    for (const mode of ['static', 'ssr'] as const) {
      expect(parseFrontendMode(MODE_LINE[mode])).toBe(mode);
    }
  });

  function run(mode: 'none' | 'static' | 'ssr'): { output: string; stdout: string } {
    const dir = path.join(work, mode);
    const frontend = path.join(dir, 'apps/frontend');
    mkdirSync(path.join(frontend, 'src/config'), { recursive: true });
    if (mode !== 'none') {
      writeFileSync(path.join(frontend, 'wrangler.toml'), 'name = "app"\n');
      writeFileSync(path.join(frontend, 'src/config/frontend-mode.ts'), MODE_LINE[mode]);
    }
    const outputFile = path.join(dir, 'output');
    writeFileSync(outputFile, '');
    const script = job().steps.find((step) => step.id === 'config')?.run;
    if (script === undefined) throw new Error(`${WORKFLOW}: deploy_dry_run has no config step`);
    const stdout = execFileSync('bash', ['-e', '-c', script], {
      cwd: dir,
      env: { PATH: process.env['PATH'], WEBSITE_PATH: 'apps/frontend', GITHUB_OUTPUT: outputFile },
      encoding: 'utf-8',
    });
    return { output: readFileSync(outputFile, 'utf-8'), stdout };
  }

  it('dry-runs a static frontend', () => {
    expect(run('static')).toEqual({ output: 'dry-run=true\n', stdout: '' });
  });

  it('skips a frontend that has not chosen a mode', () => {
    const { output, stdout } = run('none');
    expect(output).toBe('dry-run=false\n');
    expect(stdout).toMatch(/^::notice::apps\/frontend has no wrangler\.toml/);
  });

  it('dry-runs an SSR frontend without cloudflare.config.ts', () => {
    expect(run('ssr')).toEqual({ output: 'dry-run=true\n', stdout: '' });
  });
});

/**
 * A website with cloudflare.config.ts: its build writes a Build Output to `.cloudflare/output/v1/`, outside the dist/
 * artifact, so Build Website dry-runs it with the workspace's cf, and deploy_dry_run skips it. The config step tests
 * cloudflare.config.ts first: such a website has no wrangler.toml, which would otherwise read as "no mode chosen".
 */
describe('a cf website', () => {
  const FIXTURE = path.join(DEVKIT_ROOT, 'tools/create-gco-app/acceptance/fixtures/cf-build-output/staging');
  let work = '';
  beforeAll(() => {
    work = mkdtempSync(path.join(tmpdir(), 'gco-cf-dry-run-'));
  });
  afterAll(() => {
    if (work) rmSync(work, { recursive: true, force: true });
  });

  function website(name: string, options: { build?: boolean; cf?: boolean; config?: boolean } = {}): string {
    const dir = path.join(work, name, 'apps/frontend');
    mkdirSync(dir, { recursive: true });
    if (options.config !== false) writeFileSync(path.join(dir, 'cloudflare.config.ts'), 'export default {};\n');
    if (options.build !== false) cpSync(FIXTURE, path.join(dir, '.cloudflare/output/v1'), { recursive: true });
    if (options.cf !== false) {
      mkdirSync(path.join(dir, 'node_modules/.bin'), { recursive: true });
      writeFileSync(
        path.join(dir, 'node_modules/.bin/cf'),
        `#!/usr/bin/env bash\necho "CF $PWD|$*|$CF_SEND_TELEMETRY|$CLOUDFLARE_DEPENDENCIES_INSTRUMENTATION|$(ls -A)"\n`,
        { mode: 0o755 },
      );
    }
    return dir;
  }

  function buildStep(dir: string): { status: number; out: string; runnerTemp: string } {
    const workflow = parseYaml(readFileSync(WORKFLOW, 'utf-8')) as {
      jobs: Record<string, { steps: (Step & { env?: Record<string, string> })[] }>;
    };
    const step = workflow.jobs['build_website']!.steps.find((s) => s.name === 'Dry-run the cf deploy of the Build Output');
    if (step?.run === undefined) throw new Error(`${WORKFLOW}: build_website has no cf dry-run step`);
    const runnerTemp = mkdtempSync(path.join(work, 'runner-temp-'));
    try {
      const out = execFileSync('bash', ['-e', '-c', step.run], {
        cwd: dir,
        env: { PATH: process.env['PATH'], RUNNER_TEMP: runnerTemp, ...step.env },
        encoding: 'utf-8',
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      return { status: 0, out, runnerTemp };
    } catch (error) {
      const e = error as { status?: number; stdout?: string };
      if (typeof e.status !== 'number') throw error;
      return { status: e.status, out: e.stdout ?? '', runnerTemp };
    }
  }

  it('Build Website dry-runs the Build Output with the installed cf, from a copy outside the checkout', () => {
    const r = buildStep(website('ok'));
    expect(r.status, r.out).toBe(0);
    expect(r.out).toContain('Dry-running the Build Output built in mode staging: cf deploy --prebuilt --dry-run');
    const line = r.out.split('\n').find((l) => l.startsWith('CF '))!;
    const [cwd, args, telemetry, instrumentation, listing] = line.slice(3).split('|');
    expect(realpathSync(path.dirname(cwd!))).toBe(realpathSync(r.runnerTemp));
    expect(args).toBe('deploy --prebuilt --dry-run');
    expect([telemetry, instrumentation]).toEqual(['false', 'false']);
    expect(listing).toBe('.cloudflare');
  });

  it('Build Website fails when the build wrote no Build Output, or the website installs no cf', () => {
    expect(buildStep(website('no-build', { build: false })).out).toContain('wrote no Build Output');
    expect(buildStep(website('no-build', { build: false })).status).toBe(1);
    const noCf = buildStep(website('no-cf', { cf: false }));
    expect(noCf.status).toBe(1);
    expect(noCf.out).toContain('installs no cf');
  });

  it('Build Website skips a website without cloudflare.config.ts', () => {
    const r = buildStep(website('wrangler', { config: false, build: false, cf: false }));
    expect(r.status).toBe(0);
    expect(r.out).toContain('no cf dry run');
  });

  it('deploy_dry_run skips it, naming where it was dry-run, though it has no wrangler.toml', () => {
    const dir = path.join(work, 'config-step');
    mkdirSync(path.join(dir, 'apps/frontend'), { recursive: true });
    writeFileSync(path.join(dir, 'apps/frontend/cloudflare.config.ts'), 'export default {};\n');
    const outputFile = path.join(dir, 'output');
    writeFileSync(outputFile, '');
    const stdout = execFileSync('bash', ['-e', '-c', job().steps.find((step) => step.id === 'config')!.run!], {
      cwd: dir,
      env: { PATH: process.env['PATH'], WEBSITE_PATH: 'apps/frontend', GITHUB_OUTPUT: outputFile },
      encoding: 'utf-8',
    });
    expect(readFileSync(outputFile, 'utf-8')).toBe('dry-run=false\n');
    expect(stdout).toMatch(/^::notice::apps\/frontend deploys a Build Output with cf: Build Website dry-ran it/);
  });
});
