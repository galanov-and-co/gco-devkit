/**
 * UNIT — the template lint gate (gco-devkit#1323) runs in the fast tier and before push.
 *
 * `lint:code` ignores `templates/**`, so `lint:templates` is the only fast gate that runs a generated project's own
 * ESLint over the templates. This proves it is the last step of devkit CI's `Build setup`, bounded by its own
 * `timeout-minutes`, and that create-gco-app's `quality:local` runs it after `lint:code`.
 *
 * Leaf imports only: importing the acceptance harness barrel installs process signal handlers.
 */

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse as parseYaml } from 'yaml';

import { DEVKIT_ROOT } from '../harness/devkit-root.js';

const COMMAND = 'pnpm -C tools/create-gco-app lint:templates';

interface Step {
  readonly name?: string;
  readonly run?: string;
  readonly 'timeout-minutes'?: unknown;
}

async function setupSteps(): Promise<Step[]> {
  const text = await readFile(path.join(DEVKIT_ROOT, '.github', 'workflows', 'devkit-ci.yml'), 'utf8');
  const workflow = parseYaml(text) as { jobs: Record<string, { steps?: Step[] }> };
  return workflow.jobs['setup']?.steps ?? [];
}

describe('devkit CI and quality:local run lint:templates', () => {
  it("is Build setup's last step, after Lint the workspace, with its own timeout-minutes", async () => {
    const steps = await setupSteps();
    expect(steps.length).toBeGreaterThan(0);
    const last = steps.at(-1)!;
    expect(last.run?.trim()).toBe(COMMAND);
    expect(Number.isInteger(last['timeout-minutes']) && (last['timeout-minutes'] as number) > 0).toBe(true);
    const lintWorkspace = steps.findIndex((s) => s.name === 'Lint the workspace');
    expect(lintWorkspace).toBeGreaterThanOrEqual(0);
    expect(steps.filter((s) => s.run?.includes('lint:templates'))).toHaveLength(1);
  });

  it("create-gco-app's quality:local runs it after lint:code", async () => {
    const manifest = JSON.parse(
      await readFile(path.join(DEVKIT_ROOT, 'tools', 'create-gco-app', 'package.json'), 'utf8'),
    ) as { scripts: Record<string, string> };
    expect(manifest.scripts['lint:templates']).toBe('tsx scripts/lint-templates.ts');
    const parts = (manifest.scripts['quality:local'] ?? '').split('&&').map((s) => s.trim());
    expect(parts).toContain('pnpm lint:templates');
    expect(parts.indexOf('pnpm lint:templates')).toBeGreaterThan(parts.indexOf('pnpm lint:code'));
  });
});
