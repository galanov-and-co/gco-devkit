/**
 * A cf website's Build Output reaches every job that serves its build.
 *
 * A website with cloudflare.config.ts builds to `.cloudflare/output/v1/`, outside the dist/ artifact: the Worker's
 * bundle and its assets, the pages' scripts and styles among them. The jobs after the build serve that build
 * (`astro preview`, or the served pages' `wrangler dev`) or read its assets, so without the tree each one fails or
 * renders every page again from nothing (the page-weight budgets failed with ENOENT on the Build Output's assets).
 *
 * The performance job's Lighthouse reports stay on the runner: its lhci step forces the filesystem upload target.
 */
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { describe, expect, it } from 'vitest';
import { DEVKIT_ROOT } from '../harness/devkit-root.js';

const WORKFLOW = path.join(DEVKIT_ROOT, '.github/workflows/gco-website-ci.yml');

interface Step {
  id?: string;
  name?: string;
  uses?: string;
  if?: string;
  with?: Record<string, string | boolean | number>;
}

interface Job {
  needs?: string | string[];
  outputs?: Record<string, string>;
  steps?: Step[];
}

async function workflowJobs(): Promise<Record<string, Job>> {
  const doc = parseYaml(await readFile(WORKFLOW, 'utf-8')) as { jobs: Record<string, Job> };
  return doc.jobs;
}

const UPLOAD_NAME = 'website-build-output-${{ steps.suffix.outputs.value }}';
const DOWNLOAD_NAME = 'website-build-output-${{ needs.setup.outputs.artifact-suffix }}';
const TREE = '${{ inputs.website-path }}/.cloudflare/output/v1';

/** The jobs after the build that serve the build or read its assets. */
const SERVING_JOBS = [
  'page_weight_budgets',
  'performance_checks',
  'accessibility_tests',
  'visual_regression_tests',
  'seo_validation',
];

describe('gco-website-ci.yml: the Build Output artifact', () => {
  it('is uploaded by the build job, hidden files included, when the build wrote one', async () => {
    const build = (await workflowJobs())['build_website']!;
    const uploads = (build.steps ?? []).filter((step) => step.with?.['name'] === UPLOAD_NAME);
    expect(uploads).toHaveLength(1);
    const upload = uploads[0]!;
    expect(upload.uses).toMatch(/^actions\/upload-artifact@/);
    expect(upload.id).toBe('build-output');
    expect(upload.if).toContain("hashFiles(format('{0}/.cloudflare/output/v1/config.json', inputs.website-path))");
    expect(upload.with).toMatchObject({
      path: TREE,
      // `.assetsignore` sits at the assets' root: without hidden files the served assets would differ from the build's.
      'include-hidden-files': true,
      'if-no-files-found': 'error',
      'retention-days': 1,
    });
    expect(build.outputs?.['build-output-uploaded']).toBe('${{ steps.build-output.outputs.artifact-id }}');
  });

  it.each(SERVING_JOBS)('is downloaded by %s into the tree the build wrote, after the dist', async (name) => {
    const job = (await workflowJobs())[name]!;
    const steps = job.steps ?? [];
    const dist = steps.findIndex((step) => step.name === 'Download dist artifact');
    const downloads = steps.filter((step) => step.with?.['name'] === DOWNLOAD_NAME);
    expect(downloads).toHaveLength(1);
    const download = downloads[0]!;
    expect(download.uses).toMatch(/^actions\/download-artifact@/);
    expect(download.if).toBe("needs.build_website.outputs.build-output-uploaded != ''");
    expect(download.with?.['path']).toBe(TREE);
    expect(dist).toBeGreaterThanOrEqual(0);
    expect(steps.indexOf(download)).toBe(dist + 1);
    expect([job.needs ?? []].flat()).toContain('build_website');
  });
});

describe('gco-website-ci.yml: Lighthouse reports', () => {
  it('stay on the runner, whatever the project config says', async () => {
    const steps = (await workflowJobs())['performance_checks']!.steps ?? [];
    const lighthouse = steps.find((step) => step.id === 'lighthouse') as Step & { env?: unknown; run?: string };
    expect({ env: lighthouse.env, run: lighthouse.run }).toEqual({
      env: { LHCI_UPLOAD__TARGET: 'filesystem', LHCI_UPLOAD__OUTPUT_DIR: '.lighthouseci/reports' },
      run: 'pnpm run performance:lighthouse',
    });
  });
});
