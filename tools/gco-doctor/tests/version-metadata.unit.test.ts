import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { Component } from '../src/manifest.js';
import { versionMetadataRule } from '../src/rules/version-metadata.js';
import { rules } from '../src/runner.js';

const HOST: Component = { type: 'worker', name: 'tenant', path: 'edge/workers/tenant', role: 'durable-object' };
const TABLES = ['[version_metadata]', '[env.staging.version_metadata]', '[env.production.version_metadata]'];

let root: string;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'gco-version-metadata-rule-'));
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

/** The rule's results for `component`, whose `wrangler.toml` holds `tables`, each with `binding`. */
async function check(component: Component, tables: string[], binding = 'CF_VERSION_METADATA') {
  const dir = path.join(root, component.path);
  fs.mkdirSync(dir, { recursive: true });
  const envs = ['[env.staging]', 'name = "s"', '[env.production]', 'name = "p"'];
  const toml = [...envs, ...tables.flatMap((table) => [table, `binding = "${binding}"`])].join('\n');
  fs.writeFileSync(path.join(dir, 'wrangler.toml'), toml);
  return versionMetadataRule.run(root, {
    name: 'demo',
    spec: { org: 'galanov-and-co', domain: 'demo.dev', i18n: undefined, components: [component], databases: [] },
  });
}

describe('version-metadata rule', () => {
  it('is registered', () => {
    expect(rules).toContain(versionMetadataRule);
  });

  it('passes a host that binds it at every level', async () => {
    expect(await check(HOST, TABLES)).toEqual([]);
  });

  it.each([
    [TABLES[0]!, 'The top level'],
    [TABLES[1]!, '[env.staging]'],
    [TABLES[2]!, '[env.production]'],
  ])('reports a host without %s as an error naming the level', async (table, label) => {
    const results = await check(HOST, TABLES.filter((t) => t !== table));
    expect(results).toHaveLength(1);
    expect(results[0]!.message.startsWith(`${label} does not bind CF_VERSION_METADATA`)).toBe(true);
    expect(results[0]!.action).toContain(`Restore ${table} `);
    expect(results[0]!.severity ?? 'error').toBe('error');
  });

  it('reports every level that binds another name', async () => {
    expect(await check(HOST, TABLES, 'VERSION')).toHaveLength(3);
  });

  it('asks nothing of a worker that is no host, or of a host whose wrangler.toml is a template', async () => {
    expect(await check({ type: 'worker', name: 'api', path: 'edge/workers/api' }, [])).toEqual([]);
    expect(await check({ ...HOST, deployments: 'deploy/*/tenant' }, [])).toEqual([]);
  });
});
