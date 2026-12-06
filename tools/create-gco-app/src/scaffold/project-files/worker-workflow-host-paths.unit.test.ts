/**
 * UNIT — a caller of a Durable Object host imports the host's class type, so a change under the host's path runs the
 * caller's CI; a worker that binds no host keeps its paths.
 */
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { parse as parseYaml } from 'yaml';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { Component, TemplateContext } from '../../engine/template.js';
import type { Binding } from '../../manifest/bindings.js';
import { renderWorkflows } from './workflows.js';

function contextFor(components: Component[], bindings: Binding[] = []): TemplateContext {
  return {
    projectName: 'paths',
    org: 'test-org',
    orgRepo: 'test-org/paths',
    domain: 'paths.example.com',
    components,
    databases: [],
    // The context `add binding` renders with: the bound worker's own bindings at the top level.
    bindings,
    hasComponentType: { worker: true },
  };
}

const worker = (name: string, bindings: Binding[] = []): Component => ({
  type: 'worker',
  name,
  path: `edge/workers/${name}`,
  bindings,
});
const host = (name: string): Component => ({
  type: 'worker',
  name,
  path: `edge/workers/${name}`,
  role: 'durable-object',
  classes: ['Tenant'],
});

let root: string;

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'worker-workflow-host-'));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

interface CiOn {
  on: { push: { paths: string[] }; pull_request: { paths: string[] } };
}

async function paths(name: string): Promise<string[][]> {
  const ci = parseYaml(await readFile(path.join(root, '.github', 'workflows', name), 'utf-8')) as CiOn;
  return [ci.on.push.paths, ci.on.pull_request.paths];
}

/** Whether a push or pull request changing `file` runs the workflow, by its `paths` filter. */
const runsOn = (filters: string[], file: string): boolean => filters.some((glob) => path.posix.matchesGlob(file, glob));

const HOST_FILE = 'edge/workers/tenant/src/tenant.ts';

describe("a caller's CI paths and its hosts", () => {
  it("runs the caller's CI on a change under each host it binds, and no other worker's", async () => {
    const api = worker('api', [
      { kind: 'durable-object', to: 'tenant', class: 'Tenant' },
      { kind: 'worker', to: 'web' },
      { kind: 'durable-object', to: 'tenant', class: 'Audit' },
    ]);
    // The top-level bindings are another worker's, as when `add binding` binds `web`: the caller's own count.
    await renderWorkflows(root, contextFor([api, worker('web'), host('tenant')], []));

    for (const filters of await paths('worker-api-ci.yml')) {
      expect(runsOn(filters, HOST_FILE)).toBe(true);
      expect(filters.filter((p) => p.startsWith('edge/workers/'))).toEqual([
        'edge/workers/api/**',
        'edge/workers/tenant/**',
      ]);
    }
  });

  it("leaves the CI paths of the host and of a worker that binds no host as they were", async () => {
    const api = worker('api', [{ kind: 'durable-object', to: 'tenant', class: 'Tenant' }]);
    await renderWorkflows(
      root,
      contextFor([api, worker('web'), host('tenant')], [{ kind: 'durable-object', to: 'tenant', class: 'Tenant' }]),
    );

    for (const name of ['worker-web-ci.yml', 'worker-tenant-ci.yml']) {
      for (const filters of await paths(name)) {
        expect(filters.filter((p) => p.startsWith('edge/workers/'))).toEqual([`edge/workers/${name.split('-')[1]}/**`]);
        if (name === 'worker-web-ci.yml') expect(runsOn(filters, HOST_FILE)).toBe(false);
      }
    }
  });
});
