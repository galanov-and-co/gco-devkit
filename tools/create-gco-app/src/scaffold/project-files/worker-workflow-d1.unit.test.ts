/**
 * UNIT — a worker's CI paths and the worker deploy's D1 default follow the D1 databases the worker
 * binds, never the project's first.
 */
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { parse as parseYaml } from 'yaml';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { Component, TemplateContext } from '../../engine/template.js';
import type { DatabaseResource } from '../../manifest/read.js';
import { renderWorkflows } from './workflows.js';

const DATABASES: DatabaseResource[] = [
  { type: 'd1', name: 'main', path: 'edge/d1/main', schemas: [] },
  { type: 'd1', name: 'audit', path: 'edge/d1/audit', schemas: [] },
];

function contextFor(components: Component[]): TemplateContext {
  return {
    projectName: 'paths',
    org: 'test-org',
    orgRepo: 'test-org/paths',
    domain: 'paths.example.com',
    components,
    databases: DATABASES,
    hasComponentType: { worker: true },
  };
}

const worker = (name: string, to: string[]): Component => ({
  type: 'worker',
  name,
  path: `edge/workers/${name}`,
  bindings: to.map((db) => ({ kind: 'd1' as const, to: db })),
});

let root: string;

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'worker-workflow-d1-'));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

interface CiOn {
  on: { push: { paths: string[] }; pull_request: { paths: string[] } };
}
interface DeployOn {
  on: { workflow_dispatch: { inputs: Record<string, { default?: string }> } };
}

async function read<T>(name: string): Promise<T> {
  return parseYaml(await readFile(path.join(root, '.github', 'workflows', name), 'utf-8')) as T;
}

describe('worker workflows and bound D1 databases', () => {
  it("lists each bound D1's path in the worker's CI paths, and no other database's", async () => {
    await renderWorkflows(root, contextFor([worker('api', ['audit']), worker('web', [])]));

    const api = await read<CiOn>('worker-api-ci.yml');
    const unbound = await read<CiOn>('worker-web-ci.yml');
    for (const paths of [api.on.push.paths, api.on.pull_request.paths]) {
      expect(paths).toContain('edge/d1/audit/**');
      expect(paths.filter((p) => p.startsWith('edge/d1'))).toEqual(['edge/d1/audit/**']);
    }
    expect(unbound.on.push.paths.filter((p) => p.startsWith('edge/d1'))).toEqual([]);
  });

  it('defaults the deploy inputs to the first D1 a worker binds, not the project\'s first', async () => {
    await renderWorkflows(root, contextFor([worker('web', []), worker('api', ['audit', 'main'])]));

    const inputs = (await read<DeployOn>('worker-deploy.yml')).on.workflow_dispatch.inputs;
    expect(inputs['migrations-path']?.default).toBe('edge/d1/audit');
    expect(inputs['database-name']?.default).toBe('audit-db');
  });

  it('offers no deploy default when no worker binds a D1 database', async () => {
    await renderWorkflows(root, contextFor([worker('api', [])]));

    const inputs = (await read<DeployOn>('worker-deploy.yml')).on.workflow_dispatch.inputs;
    expect(inputs['migrations-path']?.default).toBeUndefined();
    expect(inputs['database-name']?.default).toBeUndefined();
  });
});
