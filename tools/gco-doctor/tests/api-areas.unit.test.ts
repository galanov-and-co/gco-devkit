import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { Component, ProjectManifest } from '../src/manifest.js';
import { apiAreasRule } from '../src/rules/api-areas.js';
import { rules } from '../src/runner.js';

interface AreaCase {
  name: string;
  components: Component[];
  /** The specs under `packages/openapi/`, each with its paths. */
  specs?: Record<string, string[]>;
  /** The components `create` and `add` refuse, and this rule finds. */
  refused: string[];
  message: string;
}

/** The table create-gco-app's `areaProblem` is tested on too, so what `add` refuses and what this finds agree. */
const CASES = JSON.parse(
  fs.readFileSync(path.join(import.meta.dirname, 'api-areas.cases.json'), 'utf-8'),
) as AreaCase[];

let root: string;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'gco-api-areas-rule-'));
  fs.mkdirSync(path.join(root, 'packages/openapi'), { recursive: true });
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

function manifest(components: Omit<Component, 'path'>[]): ProjectManifest {
  return {
    name: 'demo',
    spec: {
      org: 'galanov-and-co',
      domain: 'demo.dev',
      i18n: undefined,
      components: components.map((c) => ({ ...c, path: `at/${c.name}` })),
      databases: [],
    },
  };
}

describe('api-areas', () => {
  it('is registered', () => {
    expect(rules).toContain(apiAreasRule);
  });

  it.each(CASES)('$name', async ({ components, specs = {}, refused, message }) => {
    for (const [file, paths] of Object.entries(specs)) {
      fs.writeFileSync(
        path.join(root, 'packages/openapi', file),
        JSON.stringify({ openapi: '3.0.4', paths: Object.fromEntries(paths.map((p) => [p, {}])) }),
      );
    }
    const results = await apiAreasRule.run(root, manifest(components));
    expect(results.map((r) => r.resource)).toEqual(refused.map((name) => `at/${name}`));
    for (const result of results) expect(result.message).toContain(message);
  });

  it('warns alone of a component from before areas, which keeps its address', async () => {
    const results = await apiAreasRule.run(root, manifest([{ type: 'go', name: 'server' }]));
    expect(results.map((r) => r.severity)).toEqual(['warn']);
  });

  it.each(['api', 'edge', 'server'])('finds a website named %s', async (name) => {
    const results = await apiAreasRule.run(root, manifest([{ type: 'website', name }]));
    expect(results).toMatchObject([{ severity: 'error', message: expect.stringContaining('is reserved') as string }]);
  });

  it('finds an "internal" that is not true', async () => {
    const results = await apiAreasRule.run(root, manifest([{ type: 'worker', name: 'owner-api', internal: false }]));
    expect(results).toMatchObject([{ severity: 'error', message: 'worker "owner-api" has "internal": false' }]);
  });

  it("finds a nested area's parent without its spec", async () => {
    const nested = [
      { type: 'worker' as const, name: 'user-api', area: 'user' },
      { type: 'worker' as const, name: 'sessions', area: 'user/session' },
    ];
    const results = await apiAreasRule.run(root, manifest(nested));
    expect(results[0]).toMatchObject({ severity: 'error', file: 'packages/openapi/user.yaml' });
  });
});
