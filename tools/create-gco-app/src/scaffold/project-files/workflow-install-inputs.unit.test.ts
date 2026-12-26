/**
 * UNIT — every rendered workflow with a `paths:` filter whose reusable runs a root `pnpm install`
 * also runs when a root file that install reads changes, so a dependency change cannot merge with
 * no CI for the components whose installed tree it changes (galanov-and-co/freerun#152).
 */
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { parse as parseYaml } from 'yaml';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { Component, TemplateContext } from '../../engine/template.js';
import { renderWorkflows } from './workflows.js';

const INSTALL_INPUTS = ['package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml', '.npmrc'];

const COMPONENTS: Component[] = [
  { type: 'website', name: 'web', path: 'website/web' },
  { type: 'worker', name: 'api', path: 'edge/workers/api' },
  { type: 'go', name: 'svc', path: 'services/svc', databases: ['core'] },
  { type: 'mobile', name: 'app', path: 'mobile/app' },
];

const context: TemplateContext = {
  projectName: 'inputs',
  org: 'test-org',
  orgRepo: 'test-org/inputs',
  domain: 'inputs.example.com',
  components: COMPONENTS,
  databases: [
    { type: 'd1', name: 'main', path: 'edge/d1/main', schemas: [] },
    { type: 'postgres', name: 'core', path: 'services/postgres/core', schemas: [] },
  ],
  hasComponentType: { website: true, worker: true, go: true },
};

let root: string;

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'workflow-install-inputs-'));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('path-filtered workflows and the root install inputs', () => {
  it('lists every root install input on both events exactly where the reusable installs', async () => {
    await renderWorkflows(root, context);

    // Per workflow with a `paths:` filter: true when every filtered event names all four inputs,
    // false when none does, 'partly' otherwise (one event, or some inputs only). A workflow
    // without a filter runs on every change and is not listed.
    const dir = path.join(root, '.github', 'workflows');
    const carried: Record<string, boolean | 'partly'> = {};
    for (const fileName of (await readdir(dir)).sort()) {
      const { on } = parseYaml(await readFile(path.join(dir, fileName), 'utf-8')) as {
        on?: Record<string, { paths?: string[] } | null>;
      };
      const events = (['push', 'pull_request'] as const).filter(
        (event) => on?.[event]?.paths !== undefined,
      );
      if (events.length === 0) continue;
      const named = events.flatMap((event) =>
        INSTALL_INPUTS.map((input) => (on?.[event]?.paths ?? []).includes(input)),
      );
      carried[fileName] = named.every(Boolean) ? true : named.some(Boolean) ? 'partly' : false;
    }

    expect(carried).toEqual({
      'd1-main-ci.yml': true,
      'e2e-ci.yml': true,
      // gco-go-ci runs no pnpm install.
      'go-svc-ci.yml': false,
      'mobile-app-ci.yml': true,
      'openapi-ci.yml': true,
      'postgres-core-ci.yml': true,
      // validate-renovate-config installs nothing.
      'renovate-config.yml': false,
      // scripts/release-deps.mjs installs nothing; of the four it reads only the lockfile.
      'release-deps.yml': 'partly',
      'website-web-ci.yml': true,
      'worker-api-ci.yml': true,
    });
  });
});

describe('CI runs that would repeat a check', () => {
  it('runs no component CI on a push to main: the merged pull request already ran it', async () => {
    await renderWorkflows(root, context);

    const dir = path.join(root, '.github', 'workflows');
    const componentCi = (await readdir(dir)).filter((fileName) => fileName.endsWith('-ci.yml')).sort();
    expect(componentCi).toEqual([
      'd1-main-ci.yml',
      'e2e-ci.yml',
      'go-svc-ci.yml',
      'mobile-app-ci.yml',
      'openapi-ci.yml',
      'postgres-core-ci.yml',
      'website-web-ci.yml',
      'worker-api-ci.yml',
    ]);
    for (const fileName of componentCi) {
      const { on } = parseYaml(await readFile(path.join(dir, fileName), 'utf-8')) as { on: Record<string, unknown> };
      expect(Object.keys(on), fileName).toEqual(['pull_request', 'workflow_dispatch']);
    }
  });

  it('lints the one e2e package once, however many websites the project has', async () => {
    const websites: Component[] = ['web', 'console', 'www'].map((name) => ({
      type: 'website',
      name,
      path: `website/${name}`,
    }));
    await renderWorkflows(root, { ...context, components: websites });

    const { jobs } = parseYaml(await readFile(path.join(root, '.github', 'workflows', 'e2e-ci.yml'), 'utf-8')) as {
      jobs: { e2e: { strategy: { matrix: { include: { name: string; lint: boolean }[] } }; with: { lint: string } } };
    };
    expect(jobs.e2e.strategy.matrix.include.map(({ name, lint }) => [name, lint])).toEqual([
      ['web', true],
      ['console', false],
      ['www', false],
    ]);
    expect(jobs.e2e.with.lint).toBe('${{ matrix.lint }}');
  });
});
