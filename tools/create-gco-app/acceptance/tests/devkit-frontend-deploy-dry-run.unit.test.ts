/**
 * UNIT — `gco-frontend-ci.yml#deploy_dry_run` runs the deploy step the way a release deploy
 * runs it: a checkout with nothing installed, no package token, and wrangler's dry run.
 *
 * The job proves a Worker deploys from a checkout with no install, so each of its three
 * conditions is held here: no step installs, `GH_PACKAGES_TOKEN` is blanked, and
 * `deploy-workers` gets `dry-run: 'true'` (anything else would deploy). Every later step waits
 * on the config step. That step's script is then run with `bash -e`, as GitHub runs it, against
 * three frontends: none chose a mode, static, and SSR (skipped: its release deploys a build made for each
 * environment, gco-devkit#739, and this job holds the pull-request build). The mode
 * fixtures go through the template's own `parseFrontendMode` too, so renaming a mode file in
 * the template reddens them before it silently stops the SSR skip.
 */

import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parse as parseYaml } from 'yaml';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEVKIT_ROOT } from '../harness/devkit-root.js';

const WORKFLOW = path.join(DEVKIT_ROOT, '.github/workflows/gco-frontend-ci.yml');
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
      env: { PATH: process.env['PATH'], FRONTEND_PATH: 'apps/frontend', GITHUB_OUTPUT: outputFile },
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

  it('skips an SSR frontend: its release deploys a build made for each environment (gco-devkit#739)', () => {
    const { output, stdout } = run('ssr');
    expect(output).toBe('dry-run=false\n');
    expect(stdout).toMatch(/^::notice::apps\/frontend is in SSR mode: its release deploys a build made for each environment.*gco-devkit#739/);
  });
});
