/**
 * UNIT — every component and database CI workflow whose reusable runs a root `pnpm install` also runs when a
 * root file that install reads changes, so a dependency change cannot merge with no CI for the
 * components whose installed tree it changes (galanov-and-co/freerun#152).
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
  hasComponentType: { website: true, worker: true },
};

interface PathsOn {
  on: { push: { paths: string[] }; pull_request: { paths: string[] } };
}

let root: string;

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'workflow-install-inputs-'));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('component CI workflows and the root install inputs', () => {
  it('lists each root install input in the push and pull_request paths', async () => {
    await renderWorkflows(root, context);
    const dir = path.join(root, '.github', 'workflows');
    const names = await readdir(dir);
    const expected = [
      'website-web-ci.yml',
      'worker-api-ci.yml',
      names.find((n) => n.startsWith('mobile-app') && n.endsWith('ci.yml')),
      'e2e-ci.yml',
      'openapi-ci.yml',
      'd1-main-ci.yml',
      'postgres-core-ci.yml',
    ];

    for (const name of expected) {
      expect(names, `${String(name)} rendered`).toContain(name);
      const { on } = parseYaml(await readFile(path.join(dir, String(name)), 'utf-8')) as PathsOn;
      expect(on.push.paths, `${String(name)} push`).toEqual(expect.arrayContaining(INSTALL_INPUTS));
      expect(on.pull_request.paths, `${String(name)} pull_request`).toEqual(
        expect.arrayContaining(INSTALL_INPUTS),
      );
    }
  });
});
