/**
 * Unit tests for readManifest — `name` identity enforcement (Phase 5.3).
 *
 * `.gco.spec.json` is the single source of truth for project identity. A
 * missing/empty `name` is a hard error; a present `name` is returned verbatim.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { readManifest } from '../src/manifest.js';

let tmpRoot: string;

beforeEach(() => {
  tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'gco-doctor-manifest-'));
});

afterEach(() => {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
});

function writeSpec(spec: unknown): void {
  fs.writeFileSync(path.join(tmpRoot, '.gco.spec.json'), JSON.stringify(spec, null, 2));
}

describe('readManifest — name enforcement', () => {
  it('reads name from .gco.spec.json', async () => {
    writeSpec({
      name: 'my-project',
      org: 'test-org',
      domain: 'test.dev',
      components: [],
      databases: [],
    });

    const manifest = await readManifest(tmpRoot);
    expect(manifest.name).toBe('my-project');
    expect(manifest.spec.org).toBe('test-org');
  });

  it('hard-errors when name is absent', async () => {
    writeSpec({
      org: 'test-org',
      domain: 'test.dev',
      components: [],
      databases: [],
    });

    await expect(readManifest(tmpRoot)).rejects.toThrow(/"name" is required/);
  });

  it('hard-errors when name is an empty string', async () => {
    writeSpec({
      name: '',
      org: 'test-org',
      domain: 'test.dev',
      components: [],
      databases: [],
    });

    await expect(readManifest(tmpRoot)).rejects.toThrow(/"name" is required/);
  });

  it('hard-errors when name is a non-string', async () => {
    writeSpec({
      name: 123,
      org: 'test-org',
      domain: 'test.dev',
      components: [],
      databases: [],
    });

    await expect(readManifest(tmpRoot)).rejects.toThrow(/"name" is required/);
  });

  it('throws a clear error when .gco.spec.json is missing', async () => {
    await expect(readManifest(tmpRoot)).rejects.toThrow(/No .gco.spec.json found/);
  });
});

// The rule judges the block, so the reader hands it over as written: a repair here would hide from the rule the
// block it must refuse.
describe('readManifest — the i18n block is read as written', () => {
  it('reads a present block verbatim', async () => {
    const i18n = { defaultLocale: 'de', locales: ['de', 42, ''] };
    writeSpec({ name: 'demo', org: 'test-org', domain: 'test.dev', i18n, components: [], databases: [] });

    expect((await readManifest(tmpRoot)).spec.i18n).toEqual(i18n);
  });

  it('reads an absent block as undefined, not as a default', async () => {
    writeSpec({ name: 'demo', org: 'test-org', domain: 'test.dev', components: [], databases: [] });

    expect((await readManifest(tmpRoot)).spec.i18n).toBeUndefined();
  });
});

describe('readManifest — the retired frontend type', () => {
  const spec = (components: unknown[]) => ({ name: 'demo', org: 'o', domain: 'demo.dev', components, databases: [] });

  it('refuses a frontend component, naming the line that fixes it', async () => {
    writeSpec(spec([{ name: 'web', type: 'frontend', path: 'frontend/web' }]));
    await expect(readManifest(tmpRoot)).rejects.toThrow(
      '.gco.spec.json lists component "web" as "type": "frontend", a type gco-doctor no longer reads. ' +
        'In .gco.spec.json, write "type": "website" for "web"; its "path" stays as it is.',
    );
  });

  it('names every frontend component in one refusal', async () => {
    writeSpec(
      spec([
        { name: 'web', type: 'frontend', path: 'frontend/web' },
        { name: 'docs', type: 'frontend', path: 'frontend/docs' },
        { name: 'api', type: 'worker', path: 'edge/workers/api' },
      ]),
    );
    await expect(readManifest(tmpRoot)).rejects.toThrow(
      '.gco.spec.json lists components "web" and "docs" as "type": "frontend", a type gco-doctor no longer reads. ' +
        'In .gco.spec.json, write "type": "website" for "web" and "docs"; their "path" stays as it is.',
    );
  });

  it('reads a website component', async () => {
    writeSpec(spec([{ name: 'web', type: 'website', path: 'frontend/web' }]));
    expect((await readManifest(tmpRoot)).spec.components).toEqual([{ name: 'web', type: 'website', path: 'frontend/web' }]);
  });
});

describe('readManifest — a worker binds through typed bindings', () => {
  const databases = [
    { type: 'd1', name: 'main', path: 'edge/d1/main', schemas: ['public'] },
    { type: 'd1', name: 'audit', path: 'edge/d1/audit', schemas: ['public'] },
    { type: 'postgres', name: 'pg', path: 'server/postgres/pg', schemas: ['public'] },
  ];
  const spec = (components: unknown[]) => ({ name: 'demo', org: 'o', domain: 'demo.dev', components, databases });

  it('reads a worker\'s bindings', async () => {
    const worker = { name: 'api', type: 'worker', path: 'edge/workers/api', bindings: [{ kind: 'd1', to: 'main' }] };
    writeSpec(spec([worker]));
    expect((await readManifest(tmpRoot)).spec.components).toEqual([worker]);
  });

  it('refuses a worker with databases, printing the bindings that replace them', async () => {
    writeSpec(spec([{ name: 'api', type: 'worker', path: 'edge/workers/api', databases: ['main', 'audit'] }]));
    await expect(readManifest(tmpRoot)).rejects.toThrow(
      'Worker "api" in .gco.spec.json binds through "databases", which gco-doctor no longer reads. ' +
        'Replace its "databases" with "bindings": [{"kind":"d1","to":"main"},{"kind":"d1","to":"audit"}].',
    );
  });

  it('refuses a worker whose databases is not a list', async () => {
    writeSpec(spec([{ name: 'api', type: 'worker', path: 'edge/workers/api', databases: 'main' }]));
    await expect(readManifest(tmpRoot)).rejects.toThrow(
      'Replace its "databases" with "bindings": [{"kind":"d1","to":"main"}].',
    );
  });

  it('keeps a binding the worker already has in the printed fix', async () => {
    const bindings = [{ kind: 'd1', to: 'audit' }];
    writeSpec(spec([{ name: 'api', type: 'worker', path: 'edge/workers/api', bindings, databases: ['main'] }]));
    await expect(readManifest(tmpRoot)).rejects.toThrow(
      'Replace its "databases" with "bindings": [{"kind":"d1","to":"audit"},{"kind":"d1","to":"main"}].',
    );
  });

  it('keeps its Durable Object and service bindings in the printed fix, after its d1 databases', async () => {
    const bindings = [
      { kind: 'durable-object', to: 'tenant', class: 'Tenant' },
      { kind: 'worker', to: 'gateway' },
    ];
    writeSpec(spec([{ name: 'api', type: 'worker', path: 'edge/workers/api', bindings, databases: ['main'] }]));
    await expect(readManifest(tmpRoot)).rejects.toThrow(
      'Replace its "databases" with "bindings": [{"kind":"d1","to":"main"},' +
        '{"kind":"durable-object","to":"tenant","class":"Tenant"},{"kind":"worker","to":"gateway"}].',
    );
  });

  const none = 'the manifest has no d1 database of';
  it.each([
    ['a name the manifest does not hold', {}, ['ghost'], `[]. Leave out "ghost": ${none} that name.`],
    ['a Postgres name', {}, ['pg'], `[]. Leave out "pg": ${none} that name.`],
    ['a D1 name and an unknown one', {}, ['main', 'ghost'], `[{"kind":"d1","to":"main"}]. Leave out "ghost": ${none} that name.`],
    ['two names it leaves out', {}, ['ghost', 'pg'], `[]. Leave out "ghost" and "pg": ${none} those names.`],
    ['a binding of another kind', { bindings: [{ kind: 'kv', to: 'audit' }] }, ['main'], '[{"kind":"d1","to":"main"}].'],
  ])('prints only the manifest\'s d1 databases for %s', async (_what, worker, names, fix) => {
    writeSpec(spec([{ name: 'api', type: 'worker', path: 'edge/workers/api', ...worker, databases: names }]));
    const refusal = await readManifest(tmpRoot).then(
      () => '',
      (err: Error) => err.message,
    );
    expect(refusal.slice(refusal.indexOf('Replace'))).toBe(`Replace its "databases" with "bindings": ${fix}`);
  });

  it('names every such worker', async () => {
    writeSpec(
      spec([
        { name: 'api', type: 'worker', path: 'edge/workers/api', databases: ['main'] },
        { name: 'jobs', type: 'worker', path: 'edge/workers/jobs', databases: [] },
      ]),
    );
    const refusal = await readManifest(tmpRoot).then(
      () => '',
      (err: Error) => err.message,
    );
    expect(refusal).toContain('Worker "api"');
    expect(refusal).toContain('Worker "jobs"');
    expect(refusal).not.toContain('Leave out');
  });

  it('keeps a go service on databases', async () => {
    const server = { name: 'server', type: 'go', path: 'server/server', databases: ['main'] };
    writeSpec(spec([server]));
    expect((await readManifest(tmpRoot)).spec.components).toEqual([server]);
  });
});
