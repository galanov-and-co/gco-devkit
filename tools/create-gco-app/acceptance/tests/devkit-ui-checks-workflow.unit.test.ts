/**
 * UNIT — `gco-ui-checks.yml`: a red check doesn't hide the next one, each event checks out the commit it is compared
 * with, and several machines share the pages and join their reports, or say whose part is missing.
 *
 * Reads the workflow and runs its steps with a `pnpm` that prints its arguments. What the checks find is
 * `packages/ui-checks`' own suite; what GitHub makes of the expressions is a caller's run.
 */

import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DEVKIT_ROOT } from '../harness/devkit-root.js';

interface Step {
  name: string;
  if?: string;
  run?: string;
  env?: Record<string, string>;
  with?: Record<string, unknown>;
}
interface Workflow {
  concurrency: { group: string };
  jobs: Record<
    'checks' | 'report',
    { if: string; strategy?: { matrix: { shard: string } }; steps: Step[] }
  >;
}

const workflow = parseYaml(
  readFileSync(path.join(DEVKIT_ROOT, '.github/workflows/gco-ui-checks.yml'), 'utf8'),
) as Workflow;

function step(job: 'checks' | 'report', name: string): Step {
  const found = workflow.jobs[job].steps.find((entry) => entry.name === name);
  if (!found) throw new Error(`${job} has no step "${name}"`);
  return found;
}

let folder: string;
beforeEach(() => {
  folder = mkdtempSync(path.join(tmpdir(), 'ui-checks-workflow-'));
});
afterEach(() => {
  rmSync(folder, { recursive: true, force: true });
});

/** Runs a step in `folder`, with a `pnpm` that prints its arguments. */
function runStep(job: 'checks' | 'report', name: string, env: Record<string, string> = {}) {
  const page = path.join(folder, 'page.md');
  const output = path.join(folder, 'output');
  writeFileSync(page, '');
  writeFileSync(output, '');
  const script = `pnpm() { echo "$*"; }\n${step(job, name).run}`;
  const { status, stdout, stderr } = spawnSync('bash', ['-ec', script], {
    cwd: folder,
    env: { ...process.env, GITHUB_STEP_SUMMARY: page, GITHUB_OUTPUT: output, ...env },
    encoding: 'utf8',
  });
  expect(stderr).toBe('');
  return {
    status,
    stdout: stdout.trim(),
    page: readFileSync(page, 'utf8'),
    output: readFileSync(output, 'utf8'),
  };
}

const pnpmArguments = (...args: Parameters<typeof runStep>): string => runStep(...args).stdout;

describe('gco-ui-checks.yml', () => {
  it('runs every check after a red one, but none without its build', () => {
    const built = "!cancelled() && steps.build.outcome == 'success'";
    expect(step('checks', 'Page check').if).toBe(`\${{ ${built} }}`);
    expect(step('checks', 'Build main').if).toBe(
      `\${{ ${built} && github.ref != 'refs/heads/main' }}`,
    );
    expect(step('checks', 'Compare with main').if).toBe(
      "${{ !cancelled() && steps.build-main.outcome == 'success' }}",
    );
    expect(step('checks', 'Component browser tests').if).toBe(
      `\${{ ${built} && matrix.shard == 1 }}`,
    );
    expect(step('checks', 'Upload the report').if).toBe(
      '${{ !cancelled() && inputs.shards == 1 }}',
    );
    expect(workflow.jobs.report.if).toMatch(/^!cancelled\(\) && inputs\.shards > 1 &&/);
  });

  it("checks out a pull request with its parent, and a run by hand with main's history", () => {
    expect(step('checks', 'Checkout').with?.['fetch-depth']).toBe(
      "${{ github.event_name == 'pull_request' && 2 || 0 }}",
    );
  });

  it('keeps two calls in one run apart', () => {
    expect(workflow.concurrency.group).toContain('${{ inputs.path }}');
    // At the end of each name, so that the parts of `website/web` don't match those of `website/web-admin`.
    const ownFolder = /-\$\{\{ steps\.artifact\.outputs\.suffix \}\}$/;
    expect(step('checks', 'Upload the report').with?.['name']).toMatch(ownFolder);
    expect(step('checks', "Upload this machine's part of the report").with?.['name']).toMatch(
      ownFolder,
    );
    expect(step('report', 'Download the parts').with?.['pattern']).toMatch(ownFolder);
  });

  it('puts nothing above the joined report when several machines ran', () => {
    expect(step('checks', 'Name the runner').if).toBe('${{ always() && inputs.shards == 1 }}');
  });

  it('gives n machines the parts 1 to n', () => {
    const lists = /^\$\{\{ fromJSON\('(.+)'\)\[inputs\.shards\] \}\}$/.exec(
      workflow.jobs.checks.strategy!.matrix.shard,
    );
    expect(JSON.parse(lists![1]!)).toEqual([[], [1], [1, 2], [1, 2, 3], [1, 2, 3, 4]]);
  });

  it('reports with the project’s own reporters on one machine, and in joinable parts on several', () => {
    for (const [name, check] of [
      ['Page check', 'page-check'],
      ['Compare with main', 'compare'],
    ] as const) {
      const test = `exec playwright test ${check} -c visual/playwright.config.ts --shard=`;
      expect(pnpmArguments('checks', name, { SHARD: '1/1', REPORTER: '' })).toBe(`${test}1/1`);
      expect(pnpmArguments('checks', name, { SHARD: '2/3', REPORTER: 'list,blob' })).toBe(
        `${test}2/3 --reporter=list,blob`,
      );
      expect(step('checks', name).env?.['PLAYWRIGHT_BLOB_OUTPUT_FILE']).toBe(
        `.visual/blob/${check}-\${{ matrix.shard }}.zip`,
      );
    }
    expect(pnpmArguments('report', 'Join the parts')).toBe(
      'exec playwright merge-reports -c visual/playwright.config.ts .visual/blob',
    );
  });

  it.each(['checks', 'report'] as const)(
    'shows the reports that exist on the page of the run: %s',
    (job) => {
      const show = () => runStep(job, "Show the report on the run's page");
      expect(show()).toMatchObject({ status: 0, page: '' });
      mkdirSync(path.join(folder, '.visual/report'), { recursive: true });
      writeFileSync(path.join(folder, '.visual/report/summary.md'), '# Visual changes\n');
      expect(show()).toMatchObject({ status: 0, page: '# Visual changes\n' });
      writeFileSync(path.join(folder, '.visual/report/page-check.md'), '# Page check\n');
      expect(show()).toMatchObject({ status: 0, page: '# Page check\n# Visual changes\n' });
    },
  );

  it.each(['checks', 'report'] as const)(
    'links to the page with the pictures first, if there is one: %s',
    (job) => {
      const names = workflow.jobs[job].steps.map(({ name }) => name);
      const steps = [
        'Name the page after its folder',
        'Upload the page',
        "Show the report on the run's page",
      ];
      expect(names.filter((name) => steps.includes(name))).toEqual(steps);
      expect(names.at(-1)).toBe('Name the runner');

      // An older `@galanov-and-co/ui-checks` writes none.
      const name = () => runStep(job, steps[0]!, { PAGE: 'ui-checks-website-web.html' });
      expect(name()).toMatchObject({ status: 0, output: '' });
      mkdirSync(path.join(folder, '.visual/report'), { recursive: true });
      writeFileSync(path.join(folder, '.visual/ui-checks.html'), '<!doctype html>');
      expect(name().output).toBe('file=.visual/ui-checks-website-web.html\n');
      expect(readFileSync(path.join(folder, '.visual/ui-checks-website-web.html'), 'utf8')).toBe(
        '<!doctype html>',
      );
      const upload = step(job, 'Upload the page');
      expect(upload.if).toMatch(/steps\.page\.outputs\.file \}\}$/);
      expect(upload.with).toMatchObject({ archive: false, 'include-hidden-files': true });

      writeFileSync(path.join(folder, '.visual/report/summary.md'), '# Visual changes\n');
      const shown = runStep(job, steps[2]!, {
        FOLDER: 'website/web',
        PAGE: 'https://example.com/1',
      });
      expect(shown.page).toBe(
        '**[Open the report with its pictures](https://example.com/1)**\n\n# Visual changes\n',
      );
      expect(shown.stdout).toBe(
        '::notice title=UI checks of website/web::Open the report with its pictures: https://example.com/1',
      );
    },
  );

  it('names a part that is missing on the page, and ends red', () => {
    mkdirSync(path.join(folder, '.visual/blob'), { recursive: true });
    const add = (part: string) => writeFileSync(path.join(folder, `.visual/blob/${part}.zip`), '');
    ['page-check-1', 'page-check-2', 'compare-2'].forEach(add);
    const missing = (CHECKS: string) =>
      runStep('report', 'Name the missing parts', { SHARDS: '2', CHECKS });
    const gap = missing('page-check compare');
    expect(gap.page).toContain('are missing: compare-1**');
    expect(gap.output).toBe('missing= compare-1\n');

    // On `main` nothing is compared.
    expect(missing('page-check').page).toBe('');
    add('compare-1');
    const whole = missing('page-check compare');
    expect([whole.page, whole.output]).toEqual(['', 'missing=\n']);

    // Without a finished download nobody knows what is missing.
    expect(step('report', 'Name the missing parts').if).toBeUndefined();

    const end = (RESULT: string, MISSING: string) =>
      runStep('report', 'Every machine passed', { RESULT, MISSING }).status;
    expect(end('success', '')).toBe(0);
    expect(end('failure', '')).toBe(1);
    expect(end('success', ' compare-2')).toBe(1);
    expect(step('report', 'Every machine passed').if).toBe('${{ !cancelled() }}');
  });

  it('runs component tests where the project has them, and says so where it has none', () => {
    const manifest = path.join(folder, 'package.json');
    writeFileSync(manifest, '{"scripts":{"test:components":"playwright test"}}');
    expect(pnpmArguments('checks', 'Component browser tests')).toBe('test:components');
    writeFileSync(manifest, '{"scripts":{"build":"vite build"}}');
    expect(pnpmArguments('checks', 'Component browser tests')).toMatch(
      /^No component browser tests/,
    );
  });
});
