/**
 * The integration jobs of the reusable frontend and workers workflows upload no report
 * directory (gco-devkit#269).
 *
 * Both jobs used to upload `.integration-tests/`. That directory is the coverage
 * `reportsDirectory` of the template integration configs, and `test:integration` runs
 * without `--coverage`, so it was never written: `if-no-files-found: warn` kept the job
 * green while every run uploaded nothing. No consumer artifact of that name existed
 * (gco-iam, nightale, 2026-10-25). The failures live in the job log; the mobile
 * workflow's integration job never had an upload.
 *
 * The second block pins the premise. If a template's `test:integration` gains
 * `--coverage`, or its integration config or vitest helper sets `coverage.enabled`, the
 * directory gets written and an upload earns its place again.
 */

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { describe, expect, it } from 'vitest';
import { componentTemplateFiles } from '../../src/scaffold/layers.js';
import { DEVKIT_ROOT } from '../harness/devkit-root.js';

const INTEGRATION_JOBS = [
  { workflow: 'gco-frontend-ci.yml', job: 'integration_tests' },
  { workflow: 'gco-workers-ci.yml', job: 'integration-tests' },
] as const;

const TEMPLATE_PACKAGES = ['website', 'worker'] as const;

interface Step {
  name?: string;
  uses?: string;
  with?: { path?: string };
}

async function stepsOf(workflow: string, job: string): Promise<Step[]> {
  const text = await readFile(path.join(DEVKIT_ROOT, '.github/workflows', workflow), 'utf8');
  const parsed = parseYaml(text) as { jobs: Record<string, { steps?: Step[] }> };
  const steps = parsed.jobs[job]?.steps;
  expect(steps, `${workflow} has no job ${job}`).toBeDefined();
  return steps ?? [];
}

describe('integration report uploads (gco-devkit#269)', () => {
  for (const { workflow, job } of INTEGRATION_JOBS) {
    it(`${workflow} ${job} uploads no .integration-tests directory`, async () => {
      const steps = await stepsOf(workflow, job);
      expect(steps.some((step) => step.uses?.startsWith('actions/checkout'))).toBe(true);
      const uploads = steps.filter(
        (step) =>
          step.uses?.startsWith('actions/upload-artifact') &&
          (step.with?.path ?? '').includes('.integration-tests'),
      );
      expect(uploads.map((step) => step.name)).toEqual([]);
    });
  }

  for (const component of TEMPLATE_PACKAGES) {
    it(`the ${component} template runs test:integration without coverage`, async () => {
      const file = (await componentTemplateFiles(component)).get('package.json.eta')!;
      const script = /"test:integration":\s*"([^"]*)"/.exec(await readFile(file, 'utf8'))?.[1];
      expect(script, `${component} declares test:integration`).toBeDefined();
      expect(script).not.toMatch(/--coverage/);
    });

    it(`the ${component} template configs never switch coverage on`, async () => {
      const files = ['vitest.integration.config.ts', 'tests/helpers/vitest-helpers.ts'];
      for (const file of files) {
        const text = await readFile((await componentTemplateFiles(component)).get(file)!, 'utf8');
        expect(text, `${component}/${file}`).not.toMatch(/\benabled\s*:/);
      }
    });
  }
});
