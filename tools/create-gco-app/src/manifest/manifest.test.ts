import { mkdir, rm, writeFile, readFile } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { describe, it, expect, afterEach } from 'vitest';
import { readCheckedManifest, readManifest, DEFAULT_I18N } from './read.js';
import type { DatabaseResource } from './read.js';
import { parseTokenSecretFlag } from './token-secret.js';
import { appendComponent, appendDatabase, appendSchemaToDatabase, updateComponentBindings } from './write.js';
import { checkProject } from './check.js';
import { BINDINGS_BEGIN_MARK, BINDINGS_END_MARK, GENERATED_TS_MARK, WHOLE_FILE_MARK } from '../generated/marks.js';
import { SPEC_FILENAME } from './find.js';

// ─── Helpers ──────────────────────────────────────────────────────────────────

function makeTmpDir(): string {
  return path.join(
    tmpdir(),
    `cga-manifest-test-${Date.now()}-${Math.random().toString(36).slice(2)}`,
  );
}

async function writeSpec(dir: string, spec: unknown): Promise<void> {
  await writeFile(
    path.join(dir, SPEC_FILENAME),
    JSON.stringify(spec, null, 2) + '\n',
    'utf-8',
  );
}

async function writePkg(dir: string, name: string): Promise<void> {
  await writeFile(
    path.join(dir, 'package.json'),
    JSON.stringify({ name }, null, 2) + '\n',
    'utf-8',
  );
}

async function readSpec(dir: string): Promise<unknown> {
  const content = await readFile(path.join(dir, SPEC_FILENAME), 'utf-8');
  return JSON.parse(content);
}

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((d) => rm(d, { recursive: true, force: true })),
  );
});

// ─── readManifest ─────────────────────────────────────────────────────────────

describe('readManifest — databases field', () => {
  it('reads databases from spec when present', async () => {
    const dir = makeTmpDir();
    tempDirs.push(dir);
    await mkdir(dir, { recursive: true });

    const db: DatabaseResource = {
      type: 'd1',
      name: 'main',
      path: 'db/main',
      schemas: ['auth'],
    };

    await writeSpec(dir, {
      org: 'my-org',
      domain: 'example.com',
      components: [],
      databases: [db],
    });
    await writePkg(dir, 'my-project');

    const manifest = await readManifest(dir);

    expect(manifest.spec.databases).toHaveLength(1);
    expect(manifest.spec.databases[0]).toEqual(db);
  });

  it('defaults databases to [] when key is absent', async () => {
    const dir = makeTmpDir();
    tempDirs.push(dir);
    await mkdir(dir, { recursive: true });

    await writeSpec(dir, {
      org: 'my-org',
      domain: 'example.com',
      components: [],
      // no databases key
    });
    await writePkg(dir, 'my-project');

    const manifest = await readManifest(dir);

    expect(manifest.spec.databases).toEqual([]);
  });
});

describe('readManifest — the retired frontend type', () => {
  async function specWith(components: unknown[]): Promise<string> {
    const dir = makeTmpDir();
    tempDirs.push(dir);
    await mkdir(dir, { recursive: true });
    await writeSpec(dir, { name: 'p', org: 'my-org', domain: 'example.com', components, databases: [] });
    return dir;
  }

  it('refuses a frontend component, naming the line that fixes it', async () => {
    const dir = await specWith([
      { name: 'web', type: 'frontend', path: 'frontend/web' },
      { name: 'api', type: 'worker', path: 'edge/workers/api' },
    ]);

    await expect(readManifest(dir)).rejects.toThrow(
      '.gco.spec.json lists component "web" as "type": "frontend", a type create-gco-app no longer reads. ' +
        'In .gco.spec.json, write "type": "website" for "web"; its "path" stays as it is.',
    );
  });

  it('names every frontend component in one refusal', async () => {
    const dir = await specWith([
      { name: 'web', type: 'frontend', path: 'frontend/web' },
      { name: 'docs', type: 'frontend', path: 'frontend/docs' },
    ]);

    await expect(readManifest(dir)).rejects.toThrow(
      '.gco.spec.json lists components "web" and "docs" as "type": "frontend", a type create-gco-app no longer ' +
        'reads. In .gco.spec.json, write "type": "website" for "web" and "docs"; their "path" stays as it is.',
    );
  });

  it('reads a website component', async () => {
    const website = { name: 'web', type: 'website', path: 'website/web' };
    const dir = await specWith([website]);

    expect((await readManifest(dir)).spec.components).toEqual([website]);
  });
});

describe('readManifest — one Postgres database', () => {
  const pg = (name: string): DatabaseResource => ({
    type: 'postgres',
    name,
    path: `server/postgres/${name}`,
    schemas: [name],
  });
  const d1 = (name: string): DatabaseResource => ({ type: 'd1', name, path: `edge/d1/${name}`, schemas: ['public'] });

  async function specWith(databases: DatabaseResource[]): Promise<string> {
    const dir = makeTmpDir();
    tempDirs.push(dir);
    await mkdir(dir, { recursive: true });
    await writeSpec(dir, { name: 'p', org: 'my-org', domain: 'example.com', components: [], databases });
    return dir;
  }

  it('refuses a spec with two Postgres databases, naming the fix', async () => {
    const dir = await specWith([pg('main'), pg('audit')]);

    await expect(readManifest(dir)).rejects.toThrow(
      '.gco.spec.json declares Postgres databases "main" and "audit": a project has one Postgres database, as a ' +
        'hub tenant has one database. Remove "audit" from "databases", and from every component\'s "databases", ' +
        'in .gco.spec.json: every command refuses this project until then. Then give each module of "audit" a ' +
        'schema in "main" (create-gco-app add schema main <schema>) and move its migrations into ' +
        '"server/postgres/main/<schema>/migrations/", or move the component that needs it into a second app. ' +
        'Last, delete "server/postgres/audit/" and every generated file that names it: its compose services, ' +
        '".github/workflows/postgres-audit-ci.yml", its pnpm-workspace.yaml entry and its release-please package.',
    );
  });

  it('names --type postgres when a D1 shares the kept database\'s name', async () => {
    const dir = await specWith([d1('main'), pg('main'), pg('audit')]);

    await expect(readManifest(dir)).rejects.toThrow('(create-gco-app add schema main <schema> --type postgres)');
  });

  it('reads several D1 databases beside one Postgres database of the same name', async () => {
    const databases = [d1('main'), d1('audit'), pg('main')];
    const dir = await specWith(databases);

    expect((await readManifest(dir)).spec.databases).toEqual(databases);
  });
});

// ─── name identity field ───────────────────────────────────────────────────────

describe('readManifest — name identity', () => {
  it('reads name from the spec (identity source) over package.json', async () => {
    const dir = makeTmpDir();
    tempDirs.push(dir);
    await mkdir(dir, { recursive: true });

    await writeSpec(dir, {
      name: 'spec-name',
      org: 'my-org',
      domain: 'example.com',
      components: [],
      databases: [],
    });
    await writePkg(dir, 'pkg-name');

    const manifest = await readManifest(dir);
    expect(manifest.name).toBe('spec-name');
  });

  it('falls back to package.json name when the spec omits name', async () => {
    const dir = makeTmpDir();
    tempDirs.push(dir);
    await mkdir(dir, { recursive: true });

    await writeSpec(dir, {
      org: 'my-org',
      domain: 'example.com',
      components: [],
      databases: [],
    });
    await writePkg(dir, 'pkg-name');

    const manifest = await readManifest(dir);
    expect(manifest.name).toBe('pkg-name');
  });

  it('survives a writeManifest round-trip (append)', async () => {
    const dir = makeTmpDir();
    tempDirs.push(dir);
    await mkdir(dir, { recursive: true });

    await writeSpec(dir, {
      name: 'round-trip',
      org: 'my-org',
      domain: 'example.com',
      components: [],
      databases: [],
    });
    await writePkg(dir, 'round-trip');

    const manifest = await readManifest(dir);
    await appendDatabase(dir, manifest, {
      type: 'd1',
      name: 'main',
      path: 'db/main',
      schemas: [],
    });

    // The rewritten spec must still carry the identity field.
    const persisted = (await readSpec(dir)) as { name?: string };
    expect(persisted.name).toBe('round-trip');
  });
});

// ─── cloudflareTokenSecret ────────────────────────────────────────────────────

describe('cloudflareTokenSecret', () => {
  async function specWith(value: unknown): Promise<string> {
    const dir = makeTmpDir();
    tempDirs.push(dir);
    await mkdir(dir, { recursive: true });
    const spec = { name: 'own-token', org: 'my-org', domain: 'example.com', cloudflareTokenSecret: value };
    await writeSpec(dir, { ...spec, components: [], databases: [] });
    return dir;
  }

  it('is read, and survives a rewrite of the spec', async () => {
    const dir = await specWith('CLOUDFLARE__CI__OWN_TOKEN');
    const manifest = await readManifest(dir);
    expect(manifest.spec.cloudflareTokenSecret).toBe('CLOUDFLARE__CI__OWN_TOKEN');
    await appendComponent(dir, manifest, { type: 'worker', name: 'api', path: 'edge/workers/api' });
    expect(await readSpec(dir)).toMatchObject({ cloudflareTokenSecret: 'CLOUDFLARE__CI__OWN_TOKEN' });
  });

  it.each(['own-token', 'GITHUB_TOKEN', 'A }} ${{ x', '', 7])('%j is refused: no GitHub secret has that name', async (value) => {
    await expect(readManifest(await specWith(value))).rejects.toThrow('cloudflareTokenSecret');
  });

  it('may name one for each environment, kept in a rewrite of the spec', async () => {
    const each = { staging: 'CLOUDFLARE__CI__OWN_STAGING_TOKEN', production: 'CLOUDFLARE__CI__OWN_PRODUCTION_TOKEN' };
    const dir = await specWith(each);
    const manifest = await readManifest(dir);
    expect(manifest.spec.cloudflareTokenSecret).toEqual(each);
    await appendComponent(dir, manifest, { type: 'worker', name: 'api', path: 'edge/workers/api' });
    expect(await readSpec(dir)).toMatchObject({ cloudflareTokenSecret: each });
  });

  // An environment left out would deploy with the shared token, and nobody would be told.
  it.each([
    { value: { staging: 'OWN_TOKEN' }, refusal: 'one each for "staging" and "production"' },
    { value: { staging: 'OWN_TOKEN', production: 'OWN_TOKEN', prod: 'OWN_TOKEN' }, refusal: 'one each for "staging" and "production"' },
    { value: { staging: 'OWN_TOKEN', production: '' }, refusal: 'for production, must name a GitHub secret' },
    { value: { staging: 'own-token', production: 'OWN_TOKEN' }, refusal: 'for staging, must name a GitHub secret' },
    { value: null, refusal: 'must name a GitHub secret' },
    { value: ['OWN_TOKEN'], refusal: 'must name a GitHub secret' },
  ])('$value is refused', async ({ value, refusal }) => {
    await expect(readManifest(await specWith(value))).rejects.toThrow(refusal);
  });

  it('`--cloudflare-token-secret` takes one name, or one for each environment', () => {
    expect(parseTokenSecretFlag('OWN_TOKEN')).toBe('OWN_TOKEN');
    expect(parseTokenSecretFlag('staging=OWN_A,production=OWN_B')).toEqual({ staging: 'OWN_A', production: 'OWN_B' });
    for (const value of ['staging=OWN_A', 'staging=OWN_A,production=', 'staging=OWN_A,production=OWN_B,production=OWN_C']) {
      expect(() => parseTokenSecretFlag(value), value).toThrow('--cloudflare-token-secret');
    }
  });
});

// ─── i18n block ───────────────────────────────────────────────────────────────

// `gco-i18n` owns the block's meaning; the scaffolder passes it through unread, so a
// block it cannot serve is refused where a component is added (`requireMaxTierShape`),
// never repaired or dropped here.
describe('readManifest — the i18n block', () => {
  async function specWith(extra: Record<string, unknown>): Promise<string> {
    const dir = makeTmpDir();
    tempDirs.push(dir);
    await mkdir(dir, { recursive: true });
    await writeSpec(dir, { name: 'i18n-project', org: 'my-org', domain: 'example.com', ...extra, components: [], databases: [] });
    await writePkg(dir, 'i18n-project');
    return dir;
  }

  it('reads a maxTier block as declared', async () => {
    const i18n = { defaultLocale: 'en', maxTier: 2, omit: ['fa'], keep: ['Acme'], index: { maxTier: 0 } };
    const manifest = await readManifest(await specWith({ i18n }));
    expect(manifest.spec.i18n).toEqual(i18n);
  });

  it('reads a locales block as declared, for add to refuse', async () => {
    const i18n = { defaultLocale: 'en', locales: ['en', 'de'] };
    const manifest = await readManifest(await specWith({ i18n }));
    expect(manifest.spec.i18n).toEqual(i18n);
  });

  it('has no block when the spec has none, and invents none', async () => {
    const manifest = await readManifest(await specWith({}));
    expect(manifest.spec).not.toHaveProperty('i18n');
  });

  it('create declares English and Tiers 0 and 1', () => {
    expect(DEFAULT_I18N).toEqual({ defaultLocale: 'en', maxTier: 1 });
  });
});

// `write.ts` re-emits a FIXED key set. A key it does not name is destroyed on the
// next `gco add` — which is exactly how `name` was lost once. These are the
// regression guards for `i18n` taking the same route.
describe('writeManifest — i18n survives the round-trip', () => {
  it.each([
    { defaultLocale: 'en', maxTier: 1, omit: ['ar'], index: { maxTier: 0 } },
    { defaultLocale: 'en', locales: ['en', 'de'] },
    { defaultLocale: 'pt-br', locales: ['pt-br'] },
  ])('keeps the block %j byte for byte across appendComponent', async (i18n) => {
    const dir = makeTmpDir();
    tempDirs.push(dir);
    await mkdir(dir, { recursive: true });
    await writeSpec(dir, { name: 'round-trip', org: 'my-org', domain: 'example.com', i18n, components: [], databases: [] });
    await writePkg(dir, 'round-trip');

    const manifest = await readManifest(dir);
    await appendComponent(dir, manifest, { name: 'main', type: 'website', path: 'website/main' });

    const persisted = (await readSpec(dir)) as { i18n?: unknown };
    expect(persisted.i18n).toEqual(i18n);
  });

  it('writes no block for a spec that had none', async () => {
    const dir = makeTmpDir();
    tempDirs.push(dir);
    await mkdir(dir, { recursive: true });
    await writeSpec(dir, { name: 'legacy', org: 'my-org', domain: 'example.com', components: [], databases: [] });
    await writePkg(dir, 'legacy');

    const manifest = await readManifest(dir);
    await appendDatabase(dir, manifest, { type: 'd1', name: 'main', path: 'edge/d1/main', schemas: [] });

    expect(await readSpec(dir)).not.toHaveProperty('i18n');
  });
});

// ─── appendDatabase ───────────────────────────────────────────────────────────

describe('appendDatabase', () => {
  it('adds a database entry and persists it to disk', async () => {
    const dir = makeTmpDir();
    tempDirs.push(dir);
    await mkdir(dir, { recursive: true });

    await writeSpec(dir, {
      org: 'my-org',
      domain: 'example.com',
      components: [],
      databases: [],
    });
    await writePkg(dir, 'my-project');

    const manifest = await readManifest(dir);

    const db: DatabaseResource = {
      type: 'postgres',
      name: 'analytics',
      path: 'db/analytics',
      schemas: [],
    };

    const updated = await appendDatabase(dir, manifest, db);

    // Returned manifest has the new entry
    expect(updated.spec.databases).toHaveLength(1);
    expect(updated.spec.databases[0]).toEqual(db);

    // Persisted to disk
    const persisted = (await readSpec(dir)) as { databases: DatabaseResource[] };
    expect(persisted.databases).toHaveLength(1);
    expect(persisted.databases[0]).toEqual(db);
  });
});

// ─── appendSchemaToDatabase ───────────────────────────────────────────────────

describe('appendSchemaToDatabase', () => {
  it('appends a schema to an existing database entry', async () => {
    const dir = makeTmpDir();
    tempDirs.push(dir);
    await mkdir(dir, { recursive: true });

    const db: DatabaseResource = {
      type: 'd1',
      name: 'main',
      path: 'db/main',
      schemas: ['auth'],
    };

    await writeSpec(dir, {
      org: 'my-org',
      domain: 'example.com',
      components: [],
      databases: [db],
    });
    await writePkg(dir, 'my-project');

    const manifest = await readManifest(dir);
    const updated = await appendSchemaToDatabase(dir, manifest, { type: 'd1', name: 'main' }, 'billing');

    // Returned manifest has both schemas
    expect(updated.spec.databases[0]?.schemas).toEqual(['auth', 'billing']);

    // Persisted to disk
    const persisted = (await readSpec(dir)) as { databases: DatabaseResource[] };
    expect(persisted.databases[0]?.schemas).toEqual(['auth', 'billing']);
  });

  it('appends to the database of the given type when a D1 and a Postgres database share the name', async () => {
    const dir = makeTmpDir();
    tempDirs.push(dir);
    await mkdir(dir, { recursive: true });
    const d1: DatabaseResource = { type: 'd1', name: 'main', path: 'edge/d1/main', schemas: ['main'] };
    const pg: DatabaseResource = { type: 'postgres', name: 'main', path: 'server/postgres/main', schemas: ['main'] };
    await writeSpec(dir, { org: 'my-org', domain: 'example.com', components: [], databases: [d1, pg] });
    await writePkg(dir, 'my-project');

    const manifest = await readManifest(dir);
    await appendSchemaToDatabase(dir, manifest, { type: 'postgres', name: 'main' }, 'ledger');

    const persisted = (await readSpec(dir)) as { databases: DatabaseResource[] };
    expect(persisted.databases).toEqual([d1, { ...pg, schemas: ['main', 'ledger'] }]);
  });

  it('throws when no database with the given name exists', async () => {
    const dir = makeTmpDir();
    tempDirs.push(dir);
    await mkdir(dir, { recursive: true });

    await writeSpec(dir, {
      org: 'my-org',
      domain: 'example.com',
      components: [],
      databases: [],
    });
    await writePkg(dir, 'my-project');

    const manifest = await readManifest(dir);

    await expect(
      appendSchemaToDatabase(dir, manifest, { type: 'd1', name: 'nonexistent' }, 'schema1'),
    ).rejects.toThrow('No d1 database named "nonexistent"');
  });
});

// ─── Typed bindings, duplicate names, the project check ───────────────────────

async function projectWith(components: unknown[], databases: unknown[] = []): Promise<string> {
  const dir = makeTmpDir();
  tempDirs.push(dir);
  await mkdir(dir, { recursive: true });
  await writeSpec(dir, { name: 'p', org: 'my-org', domain: 'example.com', components, databases });
  return dir;
}

const d1 = (name: string): DatabaseResource => ({ type: 'd1', name, path: `edge/d1/${name}`, schemas: ['public'] });
const postgres = (name: string): DatabaseResource => ({
  type: 'postgres',
  name,
  path: `server/postgres/${name}`,
  schemas: ['public'],
});

describe('readManifest — a worker binds through typed bindings', () => {
  it('reads a worker\'s d1 binding', async () => {
    const worker = { name: 'api', type: 'worker', path: 'edge/workers/api', bindings: [{ kind: 'd1', to: 'main' }] };
    const dir = await projectWith([worker], [d1('main')]);

    expect((await readManifest(dir)).spec.components).toEqual([worker]);
  });

  it('writes a worker\'s bindings as typed entries and a go service\'s as databases', async () => {
    const dir = await projectWith(
      [
        { name: 'api', type: 'worker', path: 'edge/workers/api' },
        { name: 'server', type: 'go', path: 'server/server' },
      ],
      [d1('main'), postgres('main')],
    );

    let manifest = await readManifest(dir);
    manifest = await updateComponentBindings(dir, manifest, 'api', ['main']);
    await updateComponentBindings(dir, manifest, 'server', ['main']);

    const written = (await readSpec(dir)) as { components: Record<string, unknown>[] };
    expect(written.components[0]).toEqual({
      name: 'api',
      type: 'worker',
      path: 'edge/workers/api',
      bindings: [{ kind: 'd1', to: 'main' }],
    });
    expect(written.components[1]).toEqual({ name: 'server', type: 'go', path: 'server/server', databases: ['main'] });
  });

  it('refuses a worker with databases, printing the bindings that replace them', async () => {
    const dir = await projectWith(
      [{ name: 'api', type: 'worker', path: 'edge/workers/api', databases: ['main', 'audit'] }],
      [d1('main'), d1('audit')],
    );

    await expect(readManifest(dir)).rejects.toThrow(
      'Worker "api" in .gco.spec.json binds through "databases", which create-gco-app no longer reads. ' +
        'Replace its "databases" with "bindings": [{"kind":"d1","to":"main"},{"kind":"d1","to":"audit"}].',
    );
  });

  it('refuses a worker whose databases is not a list', async () => {
    const dir = await projectWith([{ name: 'api', type: 'worker', path: 'edge/workers/api', databases: 'main' }], [d1('main')]);

    await expect(readManifest(dir)).rejects.toThrow('Replace its "databases" with "bindings": [{"kind":"d1","to":"main"}].');
  });

  it('prints a replacement the next run accepts', async () => {
    const worker = { name: 'api', type: 'worker', path: 'edge/workers/api' };
    const dir = await projectWith(
      [{ ...worker, databases: ['main', 'main', 'ghost'], bindings: [{ kind: 'd1', to: 'audit' }] }],
      [d1('main'), d1('audit')],
    );

    const refusal = await readManifest(dir).then(
      () => '',
      (err: Error) => err.message,
    );
    expect(refusal).toContain(
      'Replace its "databases" with "bindings": [{"kind":"d1","to":"audit"},{"kind":"d1","to":"main"}]. ' +
        'Leave out "ghost": the manifest has no d1 database of that name.',
    );

    const fixed = await projectWith(
      [{ ...worker, bindings: [{ kind: 'd1', to: 'audit' }, { kind: 'd1', to: 'main' }] }],
      [d1('main'), d1('audit')],
    );
    await expect(readManifest(fixed)).resolves.toBeDefined();
  });

  it.each([
    ['readManifest', readManifest],
    ['readCheckedManifest', readCheckedManifest],
  ])('%s names a mismatch in a spec with no name and no package.json', async (_label, read) => {
    const dir = makeTmpDir();
    tempDirs.push(dir);
    await mkdir(dir, { recursive: true });
    await writeSpec(dir, { org: 'o', domain: 'd.dev', components: [{ name: 'api', type: 'worker', path: 'w', databases: [] }] });

    await expect(read(dir)).rejects.toThrow('binds through "databases"');
  });

  it('refuses a worker that binds one database twice', async () => {
    const bindings = [{ kind: 'd1', to: 'main' }, { kind: 'd1', to: 'main' }];
    const dir = await projectWith([{ name: 'api', type: 'worker', path: 'edge/workers/api', bindings }], [d1('main')]);

    await expect(readManifest(dir)).rejects.toThrow(
      'Worker "api" in .gco.spec.json binds "main" more than once. Keep one entry for each in its "bindings".',
    );
  });

  it('refuses a worker with an empty databases list too', async () => {
    const dir = await projectWith([{ name: 'api', type: 'worker', path: 'edge/workers/api', databases: [] }]);

    await expect(readManifest(dir)).rejects.toThrow('Replace its "databases" with "bindings": [].');
  });

  it.each([
    ['a kind this version does not know', [{ kind: 'kv', to: 'main' }]],
    ['an entry with no target', [{ kind: 'd1' }]],
    ['a list with one entry it cannot read', [{ kind: 'd1', to: 'main' }, { kind: 'kv', to: 'main' }]],
    ['an entry that is not an object', ['main']],
    ['bindings that are not a list', { kind: 'd1', to: 'main' }],
  ])('refuses %s', async (_label, bindings) => {
    const dir = await projectWith([{ name: 'api', type: 'worker', path: 'edge/workers/api', bindings }], [d1('main')]);

    await expect(readManifest(dir)).rejects.toThrow('Worker "api" in .gco.spec.json has "bindings"');
  });

  it('refuses a d1 binding that names no D1 database', async () => {
    const dir = await projectWith(
      [{ name: 'api', type: 'worker', path: 'edge/workers/api', bindings: [{ kind: 'd1', to: 'main' }] }],
      [postgres('main')],
    );

    await expect(readManifest(dir)).rejects.toThrow('the manifest has no d1 database "main"');
  });

  it.each([
    ['go', 'server/api'],
    ['website', 'website/api'],
    ['mobile', 'mobile/api'],
  ])('refuses bindings on a %s component', async (type, componentPath) => {
    const dir = await projectWith(
      [{ name: 'api', type, path: componentPath, bindings: [{ kind: 'd1', to: 'main' }] }],
      [d1('main')],
    );

    await expect(readManifest(dir)).rejects.toThrow(`Component "${type}/api" has "bindings", which only a worker holds`);
  });

  describe('cross-script bindings', () => {
    const host = { name: 'tenant', type: 'worker', path: 'edge/workers/tenant', role: 'durable-object', classes: ['Tenant'] };
    const web = { name: 'web', type: 'worker', path: 'edge/workers/web' };
    const api = (bindings: unknown[]) => ({ name: 'api', type: 'worker', path: 'edge/workers/api', bindings });

    it('reads a durable-object binding to a host class and a worker binding to an HTTP worker', async () => {
      const bindings = [
        { kind: 'durable-object', to: 'tenant', class: 'Tenant' },
        { kind: 'worker', to: 'web' },
      ];
      const dir = await projectWith([host, web, api(bindings)]);

      expect((await readManifest(dir)).spec.components.find((c) => c.name === 'api')!.bindings).toEqual(bindings);
    });

    it.each([
      ['a durable-object binding with no class', [{ kind: 'durable-object', to: 'tenant' }]],
      ['a durable-object binding whose class is not a class name', [{ kind: 'durable-object', to: 'tenant', class: 'tenant' }]],
      ['a worker binding with a class', [{ kind: 'worker', to: 'web', class: 'Web' }]],
    ])('refuses %s', async (_label, bindings) => {
      const dir = await projectWith([host, web, api(bindings)]);

      await expect(readManifest(dir)).rejects.toThrow('Worker "api" in .gco.spec.json has "bindings"');
    });

    it.each([
      ['a missing host', { kind: 'durable-object', to: 'ghost', class: 'Ghost' }, 'names host "ghost", which the manifest does not have'],
      ['a class the host does not hold', { kind: 'durable-object', to: 'tenant', class: 'Other' }, 'names class "Other", which host "tenant" does not hold'],
      ['a host as a service', { kind: 'worker', to: 'tenant' }, 'names "tenant", a host'],
      ['itself', { kind: 'worker', to: 'api' }, 'binds itself'],
    ])('refuses a binding to %s, naming the fix', async (_label, binding, problem) => {
      const dir = await projectWith([host, web, api([binding])]);

      await expect(readManifest(dir)).rejects.toThrow(problem);
      await expect(readManifest(dir)).rejects.toThrow(`Remove it from "api"'s "bindings" in .gco.spec.json`);
    });

    it('refuses a host binding another host\'s class, naming why', async () => {
      const ledger = { ...host, name: 'ledger', path: 'edge/workers/ledger', classes: ['Ledger'] };
      const caller = { ...host, bindings: [{ kind: 'durable-object', to: 'ledger', class: 'Ledger' }] };
      const dir = await projectWith([caller, ledger]);

      await expect(readManifest(dir)).rejects.toThrow(
        'Worker "tenant"\'s durable-object binding is on a host: hosts deploy side by side',
      );
    });

    it('refuses two bindings under one env name', async () => {
      const other = { ...host, name: 'other', path: 'edge/workers/other' };
      const bindings = [
        { kind: 'durable-object', to: 'tenant', class: 'Tenant' },
        { kind: 'durable-object', to: 'other', class: 'Tenant' },
      ];
      const dir = await projectWith([host, other, api(bindings)]);

      await expect(readManifest(dir)).rejects.toThrow('under one env name (TENANT)');
    });
  });

  it('keeps a go service on databases', async () => {
    const server = { name: 'server', type: 'go', path: 'server/server', databases: ['main'] };
    const dir = await projectWith([server], [postgres('main')]);

    expect((await readManifest(dir)).spec.components).toEqual([server]);
  });
});

describe('readManifest — duplicate names', () => {
  it('refuses a component name used twice in one type', async () => {
    const dir = await projectWith([
      { name: 'api', type: 'worker', path: 'edge/workers/api' },
      { name: 'api', type: 'worker', path: 'edge/workers/api2' },
    ]);

    await expect(readManifest(dir)).rejects.toThrow(
      'Component name "api" appears 2 times in .gco.spec.json (worker, worker): a name is unique across types. ' +
        'Rename all but one',
    );
  });

  it('refuses a component name shared across types', async () => {
    const dir = await projectWith([
      { name: 'api', type: 'worker', path: 'edge/workers/api' },
      { name: 'api', type: 'go', path: 'server/api' },
    ]);

    await expect(readManifest(dir)).rejects.toThrow('Component name "api" appears 2 times in .gco.spec.json (worker, go)');
  });

  it('refuses a database name used twice within its type', async () => {
    const dir = await projectWith([], [d1('main'), { ...d1('main'), path: 'edge/d1/other' }]);

    await expect(readManifest(dir)).rejects.toThrow(
      'd1 database name "main" appears 2 times in .gco.spec.json: a name is unique within its type.',
    );
  });

  it('reads a D1 and a Postgres database that share a name', async () => {
    const dir = await projectWith([], [d1('main'), postgres('main')]);

    expect((await readManifest(dir)).spec.databases).toHaveLength(2);
  });

  it('names every mismatch in one refusal', async () => {
    const dir = await projectWith(
      [
        { name: 'web', type: 'frontend', path: 'frontend/web' },
        { name: 'api', type: 'worker', path: 'edge/workers/api', databases: ['main'] },
        { name: 'api', type: 'go', path: 'server/api' },
      ],
      [d1('main')],
    );

    const refusal = await readManifest(dir).then(
      () => '',
      (err: Error) => err.message,
    );
    expect(refusal).toContain('"type": "frontend"');
    expect(refusal).toContain('binds through "databases"');
    expect(refusal).toContain('Component name "api" appears 2 times');
  });
});

describe('readManifest — a database\'s journal table', () => {
  it('reads a D1 recorded with __d1_migrations, and one recorded without a journal table', async () => {
    const dir = await projectWith([], [{ ...d1('main'), migrationsTable: '__d1_migrations' }, d1('audit')]);

    expect((await readManifest(dir)).spec.databases).toEqual([
      { ...d1('main'), migrationsTable: '__d1_migrations' },
      d1('audit'),
    ]);
  });

  it('refuses a D1 recorded with any other journal table', async () => {
    const dir = await projectWith([], [{ ...d1('main'), migrationsTable: 'd1_migrations' }]);

    await expect(readManifest(dir)).rejects.toThrow(
      'd1 database "main" in .gco.spec.json has "migrationsTable": "d1_migrations"; a D1 database records ' +
        '"__d1_migrations", or nothing for wrangler\'s default.',
    );
  });

  it('refuses a Postgres database recorded with a journal table', async () => {
    const dir = await projectWith([], [{ ...postgres('core'), migrationsTable: '__d1_migrations' }]);

    await expect(readManifest(dir)).rejects.toThrow(
      'postgres database "core" in .gco.spec.json has "migrationsTable": "__d1_migrations"; a postgres database records none.',
    );
  });
});

describe('readManifest — a component\'s databases is a list of names', () => {
  const go = (databases: unknown) => ({ name: 'server', type: 'go', path: 'server/server', databases });

  it.each([
    ['a string', 'pg', '"pg"'],
    ['a one-letter string', 'p', '"p"'],
    ['a number', 5, '5'],
    ['a boolean', true, 'true'],
    ['null', null, 'null'],
    ['an object', { to: 'pg' }, '{"to":"pg"}'],
    ['a list holding a non-string', ['pg', 7], '["pg",7]'],
  ])('refuses %s, naming the component and the value', async (_what, value, shown) => {
    const dir = await projectWith([go(value)], [postgres('pg')]);

    const refusal = await readManifest(dir).then(
      () => '',
      (err: Error) => err.message,
    );

    expect(refusal).toContain(`Component "go/server" in ${SPEC_FILENAME} has "databases": ${shown}`);
    expect(refusal).not.toContain('binds "p"');
    expect(refusal).not.toContain('not iterable');
  });

  it('refuses it on the checked read every acting command uses', async () => {
    const dir = await projectWith([go('pg')], [postgres('pg')]);

    await expect(readCheckedManifest(dir)).rejects.toThrow('has "databases": "pg"');
  });

  it('prints the list form of a string', async () => {
    const dir = await projectWith([go('pg')], [postgres('pg')]);

    await expect(readManifest(dir)).rejects.toThrow('Replace it with "databases": ["pg"].');
  });

  it('tells a website to remove its databases', async () => {
    const dir = await projectWith([{ name: 'web', type: 'website', path: 'apps/web', databases: 'pg' }], [postgres('pg')]);

    await expect(readManifest(dir)).rejects.toThrow(`Remove "databases" from "web" in ${SPEC_FILENAME}`);
  });

  it('never prints a name the manifest does not hold', async () => {
    const dir = await projectWith([go('ghost')], [postgres('pg')]);

    const refusal = await readManifest(dir).then(
      () => '',
      (err: Error) => err.message,
    );

    expect(refusal).toContain('has "databases": "ghost"');
    expect(refusal).not.toContain('["ghost"]');
  });

  describe('every printed fix is accepted on the next run', () => {
    const types = [
      { type: 'go', name: 'server', path: 'server/server' },
      { type: 'website', name: 'web', path: 'apps/web' },
      { type: 'mobile', name: 'app', path: 'apps/app' },
    ];
    const values: [string, unknown][] = [
      ['a Postgres name', 'pg'],
      ['an unknown name', 'ghost'],
      ['a D1 name', 'main'],
      ['an empty string', ''],
      ['a number', 5],
      ['a boolean', true],
      ['null', null],
      ['an object', { to: 'pg' }],
      ['a list holding a Postgres name and a number', ['pg', 7]],
      ['a list holding an unknown name and a number', ['ghost', 7]],
    ];

    /** Apply the fix the refusal prints for this component's `databases`, as a person would. */
    function applyPrintedFix(component: Record<string, unknown>, refusal: string): void {
      const fix = /has "databases": .*?, which is not a list of database names\. ([^\n]*)/.exec(refusal)?.[1] ?? '';
      const replacement = /^Replace it with "databases": (\[.*?\])\./.exec(fix);
      if (replacement) component['databases'] = JSON.parse(replacement[1]!) as unknown;
      else if (fix.startsWith('Remove "databases"')) delete component['databases'];
      else throw new Error(`no fix to apply in: ${refusal}`);
    }

    it.each(types.flatMap((t) => values.map(([what, value]) => [t.type, what, t, value] as const)))(
      '%s with %s',
      async (_type, _what, base, value) => {
        const component: Record<string, unknown> = { ...base, databases: value };
        const databases = [postgres('pg'), d1('main')];
        const dir = await projectWith([component], databases);
        await Promise.all(
          [base.path, ...databases.map((d) => d.path)].map((p) => mkdir(path.join(dir, p), { recursive: true })),
        );

        const refusal = await readCheckedManifest(dir).then(
          () => '',
          (err: Error) => err.message,
        );
        expect(refusal).toContain('which is not a list of database names');

        applyPrintedFix(component, refusal);
        await writeSpec(dir, { name: 'p', org: 'my-org', domain: 'example.com', components: [component], databases });

        await expect(readCheckedManifest(dir)).resolves.toBeDefined();
      },
    );
  });

  it.each([
    ['absent', undefined],
    ['an empty list', []],
    ['a list of names', ['pg']],
  ])('accepts %s', async (_what, value) => {
    const dir = await projectWith([go(value)], [postgres('pg')]);

    await expect(readManifest(dir)).resolves.toBeDefined();
  });
});

describe('readManifest — the whole printed fix', () => {
  it.each([
    [
      'a worker',
      { name: 'api', type: 'worker', path: 'edge/workers/api', databases: ['main', 'ghost', 'gone'] },
      [d1('main')],
      'Replace its "databases" with "bindings": [{"kind":"d1","to":"main"}]. ' +
        'Leave out "ghost" and "gone": the manifest has no d1 database of those names.',
    ],
    [
      'a go service',
      { name: 'server', type: 'go', path: 'server/server', databases: ['pg', 'ghost', 'gone', 7] },
      [postgres('pg')],
      'Replace it with "databases": ["pg"]. Leave out "ghost" and "gone": the manifest has no postgres database of those names.',
    ],
    [
      'a worker with nothing to leave out',
      { name: 'api', type: 'worker', path: 'edge/workers/api', databases: ['main'] },
      [d1('main')],
      'Replace its "databases" with "bindings": [{"kind":"d1","to":"main"}].',
    ],
    [
      'a go service with nothing to leave out',
      { name: 'server', type: 'go', path: 'server/server', databases: 'pg' },
      [postgres('pg')],
      'Replace it with "databases": ["pg"].',
    ],
    [
      'a go service leaving out one name, listed twice',
      { name: 'server', type: 'go', path: 'server/server', databases: ['pg', 'ghost', 'ghost', 7] },
      [postgres('pg')],
      'Replace it with "databases": ["pg"]. Leave out "ghost": the manifest has no postgres database of that name.',
    ],
    [
      'a website',
      { name: 'web', type: 'website', path: 'apps/web', databases: 'pg' },
      [postgres('pg')],
      'Remove "databases" from "web" in .gco.spec.json: a website binds no database.',
    ],
    [
      'a go service with no name it can keep',
      { name: 'server', type: 'go', path: 'server/server', databases: ['ghost', 7] },
      [postgres('pg')],
      'Remove "databases" from "server" in .gco.spec.json: it names no postgres database in the manifest.',
    ],
    [
      'a mobile app',
      { name: 'app', type: 'mobile', path: 'apps/app', databases: 'pg' },
      [postgres('pg')],
      'Remove "databases" from "app" in .gco.spec.json: a mobile binds no database.',
    ],
    [
      'a worker with a number among its names',
      { name: 'api', type: 'worker', path: 'edge/workers/api', databases: ['main', 7] },
      [d1('main')],
      'Replace its "databases" with "bindings": [{"kind":"d1","to":"main"}].',
    ],
  ])('prints the whole fix for %s', async (_what, component, databases, fix) => {
    const dir = await projectWith([component], databases);

    const refusal = await readManifest(dir).then(
      () => '',
      (err: Error) => err.message,
    );

    expect(refusal.slice(refusal.indexOf(fix.slice(0, fix.indexOf(' ')))).split('\n')[0]).toBe(fix);
  });
});

describe('checkProject', () => {
  async function withDirs(dir: string, paths: string[]): Promise<void> {
    await Promise.all(paths.map((p) => mkdir(path.join(dir, p), { recursive: true })));
  }

  const GENERATED = `${GENERATED_TS_MARK}\nexport const bindings = [] as const;\n`;
  const WRANGLER = `name = "api"\n\n${BINDINGS_BEGIN_MARK}\n${BINDINGS_END_MARK}\n`;

  /** Worker `api`'s generated file and `wrangler.toml`, as given. */
  async function withWorkerFiles(dir: string, files: { generated?: string; wrangler?: string }): Promise<void> {
    await withDirs(dir, ['edge/workers/api/src', 'edge/d1/main']);
    if (files.generated !== undefined) {
      await writeFile(path.join(dir, 'edge/workers/api/src/worker.generated.ts'), files.generated, 'utf-8');
    }
    if (files.wrangler !== undefined) {
      await writeFile(path.join(dir, 'edge/workers/api/wrangler.toml'), files.wrangler, 'utf-8');
    }
  }

  const apiProject = (): Promise<string> =>
    projectWith(
      [{ name: 'api', type: 'worker', path: 'edge/workers/api', bindings: [{ kind: 'd1', to: 'main' }] }],
      [d1('main')],
    );

  it('finds nothing in a project whose recorded paths exist', async () => {
    const dir = await apiProject();
    await withWorkerFiles(dir, { generated: GENERATED, wrangler: WRANGLER });

    expect(await checkProject(dir, await readManifest(dir))).toEqual([]);
  });

  it("names a worker's missing generated file and missing region, with their fixes", async () => {
    const dir = await apiProject();
    await withWorkerFiles(dir, { wrangler: 'name = "api"\n' });

    const found = await checkProject(dir, await readManifest(dir));

    expect(found.map((m) => m.mismatch)).toEqual([
      'Worker "api" has no generated bindings file: edge/workers/api/src/worker.generated.ts is missing.',
      'Worker "api"\'s edge/workers/api/wrangler.toml holds no generated bindings region.',
    ]);
    // The whole marker lines, as the check compares them: a shortened line pasted back is refused again.
    expect(found[1]!.fix).toContain(`"${BINDINGS_BEGIN_MARK}"`);
    expect(found[1]!.fix).toContain(`"${BINDINGS_END_MARK}"`);
  });

  it("names a worker's region with a second begin mark, as add refuses it", async () => {
    const dir = await apiProject();
    const region = WRANGLER.slice(WRANGLER.indexOf(BINDINGS_BEGIN_MARK));
    await withWorkerFiles(dir, { generated: GENERATED, wrangler: WRANGLER + region });

    const found = await checkProject(dir, await readManifest(dir));

    expect(found.map((m) => m.mismatch)).toEqual([
      `Worker "api"'s edge/workers/api/wrangler.toml holds more than one "${BINDINGS_BEGIN_MARK}" line.`,
    ]);
    expect(found[0]!.fix).toContain('Keep one region');
  });

  it("names a worker's unclosed region and an unmarked generated file", async () => {
    const dir = await apiProject();
    await withWorkerFiles(dir, {
      generated: 'export const bindings = [] as const;\n',
      wrangler: WRANGLER.replace(`${BINDINGS_END_MARK}\n`, ''),
    });

    const found = await checkProject(dir, await readManifest(dir));

    expect(found.map((m) => m.mismatch)).toEqual([
      `Worker "api" has no generated bindings file: edge/workers/api/src/worker.generated.ts is not opened by "${GENERATED_TS_MARK}".`,
      'Worker "api"\'s edge/workers/api/wrangler.toml never closes its generated bindings region.',
    ]);
  });

  it("names an unmarked workflow file create-gco-app writes, and never reads a product's own", async () => {
    const dir = await apiProject();
    await withWorkerFiles(dir, { generated: GENERATED, wrangler: WRANGLER });
    const workflows = path.join(dir, '.github', 'workflows');
    await mkdir(workflows, { recursive: true });
    await writeFile(path.join(workflows, 'deploy-staging.yml'), 'name: Deploy staging\n', 'utf-8');
    await writeFile(path.join(workflows, 'worker-api-ci.yml'), `${WHOLE_FILE_MARK}\nname: api - CI\n`, 'utf-8');
    await writeFile(path.join(workflows, 'product-nightly.yml'), 'name: Nightly\n', 'utf-8');

    const found = await checkProject(dir, await readManifest(dir));

    expect(found.map((m) => m.mismatch)).toEqual([
      `.github/workflows/deploy-staging.yml is a file create-gco-app writes, and it is not marked as generated: line 1 is not "${WHOLE_FILE_MARK}".`,
    ]);
  });

  it('names each recorded path that is missing, with its fix', async () => {
    const dir = await projectWith(
      [
        { name: 'api', type: 'worker', path: 'edge/workers/api', bindings: [{ kind: 'd1', to: 'main' }] },
        { name: 'web', type: 'website', path: 'website/web' },
      ],
      [d1('main')],
    );
    await withDirs(dir, ['website/web']);

    const found = await checkProject(dir, await readManifest(dir));

    expect(found.map((m) => m.mismatch)).toEqual([
      'Component "worker/api" records path "edge/workers/api", which is not a directory.',
      'Database "d1/main" records path "edge/d1/main", which is not a directory.',
    ]);
    for (const { fix } of found) expect(fix).toContain('.gco.spec.json');
  });

  it('counts a file at a recorded path as a mismatch', async () => {
    const dir = await projectWith([{ name: 'web', type: 'website', path: 'website/web' }]);
    await mkdir(path.join(dir, 'website'), { recursive: true });
    await writeFile(path.join(dir, 'website/web'), 'not a directory', 'utf-8');

    const found = await checkProject(dir, await readManifest(dir));

    expect(found.map((m) => m.mismatch)).toEqual([
      'Component "website/web" records path "website/web", which is not a directory.',
    ]);
  });

  describe('a worker with the i18n part, and one without', () => {
    const I18N_PIECES = ['src/i18n/request.ts', 'src/i18n/negotiate.ts'];

    /** Worker `api`, `"i18n": true` when `flagged`, holding the part's pieces when `pieces`. */
    async function i18nProject(flagged: boolean, pieces: boolean): Promise<string> {
      const dir = await projectWith(
        [{ name: 'api', type: 'worker', path: 'edge/workers/api', ...(flagged ? { i18n: true } : {}) }],
        [],
      );
      await withWorkerFiles(dir, { generated: GENERATED, wrangler: WRANGLER });
      await mkdir(path.join(dir, 'edge/workers/api/src/i18n'), { recursive: true });
      const scripts = pieces ? { 'i18n:sync': 'gco-i18n sync --root ../../.. --component api' } : {};
      await writeFile(path.join(dir, 'edge/workers/api/package.json'), JSON.stringify({ scripts }), 'utf-8');
      if (pieces) {
        for (const piece of I18N_PIECES) await writeFile(path.join(dir, 'edge/workers/api', piece), '', 'utf-8');
      }
      return dir;
    }

    it('finds nothing in a worker with the flag and every piece, or with neither', async () => {
      const localized = await i18nProject(true, true);
      expect(await checkProject(localized, await readManifest(localized))).toEqual([]);
      const plain = await i18nProject(false, false);
      expect(await checkProject(plain, await readManifest(plain))).toEqual([]);
    });

    it('names each piece a worker with the flag lacks, and the add i18n that writes them', async () => {
      const dir = await i18nProject(true, false);
      const found = await checkProject(dir, await readManifest(dir));
      expect(found).toEqual([
        {
          mismatch:
            'Worker "api" records "i18n": true and lacks the i18n part\'s edge/workers/api/src/i18n/request.ts, ' +
            'edge/workers/api/src/i18n/negotiate.ts and "i18n:sync" script in edge/workers/api/package.json.',
          fix: 'Run `create-gco-app add i18n api`, which writes the missing pieces.',
        },
      ]);
    });

    it('names the pieces a worker without the flag holds, and the flag to write by hand', async () => {
      const dir = await i18nProject(false, true);
      const found = await checkProject(dir, await readManifest(dir));
      expect(found).toEqual([
        {
          mismatch:
            'Worker "api" holds the i18n part (edge/workers/api/src/i18n/request.ts, ' +
            'edge/workers/api/src/i18n/negotiate.ts and "i18n:sync" script in edge/workers/api/package.json), ' +
            'and .gco.spec.json does not record "i18n": true for it.',
          fix: 'Write "i18n": true on "api" in .gco.spec.json.',
        },
      ]);
    });

    it("reads no worker's i18n part while add i18n fills one in", async () => {
      for (const [flagged, pieces] of [
        [true, false],
        [false, true],
      ] as const) {
        const dir = await i18nProject(flagged, pieces);
        const manifest = await readManifest(dir);
        expect(await checkProject(dir, manifest, { fillingI18n: true })).toEqual([]);
        await expect(readCheckedManifest(dir, { fillingI18n: true })).resolves.toMatchObject({ spec: manifest.spec });
        await expect(readCheckedManifest(dir)).rejects.toThrow('Worker "api"');
      }
    });

    it('refuses an "i18n" on a worker other than true, on every read', async () => {
      const dir = await projectWith([{ name: 'api', type: 'worker', path: 'edge/workers/api', i18n: { languages: [] } }]);
      await expect(readCheckedManifest(dir)).rejects.toThrow(
        'Worker "api" in .gco.spec.json has "i18n": {"languages":[]}; a worker records "i18n": true, or nothing. ' +
          'Remove the key; then `create-gco-app add i18n api` gives it the i18n part, for a worker that shows people ' +
          'text.',
      );
    });
  });

  it('refuses a frontend component handed to it, with the fix readManifest gives', async () => {
    const dir = await projectWith([]);
    await withDirs(dir, ['frontend/web']);
    const manifest = await readManifest(dir);
    const frontend = { name: 'web', type: 'frontend', path: 'frontend/web' } as unknown as (typeof manifest.spec.components)[number];

    const found = await checkProject(dir, { ...manifest, spec: { ...manifest.spec, components: [frontend] } });

    expect(found).toHaveLength(1);
    expect(found[0]!.mismatch).toContain('as "type": "frontend"');
    expect(found[0]!.fix).toBe('In .gco.spec.json, write "type": "website" for "web"; its "path" stays as it is.');
  });
});

describe('readManifest — a worker\'s role and a host\'s classes', () => {
  const host = (extra: Record<string, unknown> = {}): Record<string, unknown> => ({
    name: 'tenant',
    type: 'worker',
    path: 'edge/workers/tenant',
    role: 'durable-object',
    classes: ['Tenant'],
    ...extra,
  });

  it('reads a host with its classes, an HTTP worker with no role, and one that writes "http"', async () => {
    const dir = await projectWith([
      host({ classes: ['Tenant', 'ChatRoom'] }),
      { name: 'api', type: 'worker', path: 'edge/workers/api' },
      { name: 'gateway', type: 'worker', path: 'edge/workers/gateway', role: 'http' },
      host({ name: 'empty', path: 'edge/workers/empty', classes: [] }),
    ]);
    const { spec } = await readManifest(dir);
    expect(spec.components.map((c) => [c.name, c.role, c.classes])).toEqual([
      ['tenant', 'durable-object', ['Tenant', 'ChatRoom']],
      ['api', undefined, undefined],
      ['gateway', 'http', undefined],
      ['empty', 'durable-object', []],
    ]);
  });

  it.each([
    [
      'a role on a website',
      [{ name: 'web', type: 'website', path: 'website/web', role: 'http' }],
      'Component "website/web" in .gco.spec.json has "role", which only a worker holds. Remove "role" from "web" in .gco.spec.json.',
    ],
    [
      'classes on a Go service',
      [{ name: 'billing', type: 'go', path: 'server/go/billing', classes: ['Billing'] }],
      'Component "go/billing" in .gco.spec.json has "classes", which only a worker holds. Remove "classes" from "billing" in .gco.spec.json.',
    ],
    [
      'an unknown role',
      [{ name: 'api', type: 'worker', path: 'edge/workers/api', role: 'queue' }],
      'Worker "api" in .gco.spec.json has "role": "queue", a role this version does not know. Write "role": ' +
        '"durable-object" for a host of Durable Object classes, or remove the key for an HTTP worker.',
    ],
    [
      'classes on an HTTP worker',
      [{ name: 'api', type: 'worker', path: 'edge/workers/api', classes: ['Api'] }],
      'Worker "api" in .gco.spec.json lists "classes" and is not a host: only a worker of "role": "durable-object" ' +
        'holds classes. Remove "classes" from "api" in .gco.spec.json; `create-gco-app add durable-object <host> ' +
        '--class <Class>` puts a class in a host.',
    ],
    [
      'a host with no classes key',
      [host({ classes: undefined })],
      'Host "tenant" in .gco.spec.json records no "classes". Write "classes": ["Tenant"] on "tenant", or the names ' +
        'its classes have.',
    ],
    [
      'a host whose classes is a string',
      [host({ classes: 'Tenant' })],
      'Host "tenant" in .gco.spec.json has "classes": "Tenant", which is not a list of class names. Write "classes" ' +
        'on "tenant" as a list of unique PascalCase class names.',
    ],
    [
      'a class name that is not PascalCase',
      [host({ classes: ['tenant'] })],
      'Host "tenant" in .gco.spec.json lists a class it cannot hold: "tenant" is not a class name: write it in ' +
        'PascalCase, a capital letter then letters and digits.',
    ],
    [
      'a reserved class name',
      [host({ classes: ['Env'] })],
      'Host "tenant" in .gco.spec.json lists a class it cannot hold: "Env" is a name every host already uses.',
    ],
    [
      'the shell module as a class name',
      [host({ classes: ['ObjectShell'] })],
      'Host "tenant" in .gco.spec.json lists a class it cannot hold: "ObjectShell" is a name every host already uses.',
    ],
    [
      'the stub module as a class name',
      [host({ classes: ['ObjectStub'] })],
      'Host "tenant" in .gco.spec.json lists a class it cannot hold: "ObjectStub" is a name every host already uses.',
    ],
    [
      'a class listed twice',
      [host({ classes: ['Tenant', 'Tenant'] })],
      'Host "tenant" in .gco.spec.json lists "Tenant" twice, or two classes sharing a module name.',
    ],
  ])('refuses %s, naming the fix', async (_what, components, message) => {
    const dir = await projectWith(components);
    await expect(readManifest(dir)).rejects.toThrow(message);
  });
});

describe('readManifest — a website\'s own domain', () => {
  it('reads a website with a domain of its own', async () => {
    const dir = await projectWith([
      { name: 'www', type: 'website', path: 'website/www' },
      { name: 'account', type: 'website', path: 'website/account', domain: 'account.example.org' },
    ]);
    const { spec } = await readManifest(dir);
    expect(spec.components.map((c) => [c.name, c.domain])).toEqual([
      ['www', undefined],
      ['account', 'account.example.org'],
    ]);
  });

  it("reads a website whose domain is the project's as one that shares it", async () => {
    const dir = await projectWith([{ name: 'www', type: 'website', path: 'website/www', domain: 'example.com' }]);
    expect((await readManifest(dir)).spec.components[0]?.domain).toBe('example.com');
  });

  it.each([
    [
      'a domain on a worker',
      [{ name: 'api', type: 'worker', path: 'edge/workers/api', domain: 'api.example.org' }],
      'Component "worker/api" in .gco.spec.json has "domain", which only a website holds. Remove "domain" from ' +
        '"api" in .gco.spec.json.',
    ],
    [
      'a domain that is no host name',
      [{ name: 'docs', type: 'website', path: 'website/docs', domain: 'https://docs.example.org' }],
      'Website "docs" in .gco.spec.json has "domain": "https://docs.example.org" is not a host name such as ' +
        'app.example.com (lowercase letters, digits, hyphens and dots). Write "domain" as the website\'s own host, ' +
        'such as app.example.com, or remove it for a website on the project\'s "domain".',
    ],
    [
      'a domain that is not a string',
      [{ name: 'docs', type: 'website', path: 'website/docs', domain: true }],
      'Website "docs" in .gco.spec.json has "domain": true is not a host name.',
    ],
    [
      'two websites on one domain',
      [
        { name: 'docs', type: 'website', path: 'website/docs', domain: 'docs.example.org' },
        { name: 'help', type: 'website', path: 'website/help', domain: 'docs.example.org' },
      ],
      'Website "docs" in .gco.spec.json has "domain": "docs.example.org" is website "help"\'s domain already.',
    ],
    [
      "a domain that is another website's staging host",
      [
        { name: 'docs', type: 'website', path: 'website/docs', domain: 'docs.example.org' },
        { name: 'help', type: 'website', path: 'website/help', domain: 'staging.docs.example.org' },
      ],
      'Website "help" in .gco.spec.json has "domain": "staging.docs.example.org" is the staging host of website "docs".',
    ],
    [
      "a domain that is the project's staging host",
      [{ name: 'status', type: 'website', path: 'website/status', domain: 'staging.example.com' }],
      'Website "status" in .gco.spec.json has "domain": "staging.example.com" is the staging host of the project.',
    ],
  ])('refuses %s, naming the fix', async (_what, components, message) => {
    const dir = await projectWith(components);
    await expect(readManifest(dir)).rejects.toThrow(message);
  });
});

describe('checkProject — a host\'s classes module', () => {
  async function hostProject(classesModule: string | undefined, i18n = false): Promise<string> {
    const dir = await projectWith([
      {
        name: 'tenant',
        type: 'worker',
        path: 'edge/workers/tenant',
        role: 'durable-object',
        classes: ['Tenant'],
        ...(i18n ? { i18n: true } : {}),
      },
    ]);
    await mkdir(path.join(dir, 'edge/workers/tenant/src'), { recursive: true });
    const at = (rel: string): string => path.join(dir, 'edge/workers/tenant', rel);
    await writeFile(at('src/worker.generated.ts'), `${GENERATED_TS_MARK}\nexport const classes = ['Tenant'] as const;\n`);
    await writeFile(at('wrangler.toml'), `name = "tenant"\n\n${BINDINGS_BEGIN_MARK}\n${BINDINGS_END_MARK}\n`);
    if (classesModule !== undefined) await writeFile(at('src/classes.generated.ts'), classesModule);
    return dir;
  }

  it('finds nothing in a host whose classes module opens with its mark', async () => {
    const dir = await hostProject(`${GENERATED_TS_MARK}\nexport { Tenant } from './tenant.js';\n`);
    expect(await checkProject(dir, await readManifest(dir))).toEqual([]);
  });

  it('names a host whose classes module is missing or unmarked, and the add that writes it', async () => {
    for (const [text, state] of [
      [undefined, 'missing'],
      ["export { Tenant } from './tenant.js';\n", `not opened by "${GENERATED_TS_MARK}"`],
    ] as const) {
      const dir = await hostProject(text);
      expect(await checkProject(dir, await readManifest(dir))).toEqual([
        {
          mismatch: `Host "tenant" has no generated classes module: edge/workers/tenant/src/classes.generated.ts is ${state}.`,
          fix: "Run `create-gco-app add durable-object tenant`, which writes it from the host's \"classes\".",
        },
      ]);
    }
  });
  it("reads a host's i18n part by its role: the renderer, not an HTTP worker's locale negotiation", async () => {
    const classes = `${GENERATED_TS_MARK}\nexport { Tenant } from './tenant.js';\n`;
    const at = (dir: string, rel: string): string => path.join(dir, 'edge/workers/tenant', rel);
    const localized = await hostProject(classes, true);
    await writeFile(at(localized, 'package.json'), JSON.stringify({ scripts: { 'i18n:sync': 'gco-i18n sync' } }));
    expect(await checkProject(localized, await readManifest(localized))).toEqual([
      {
        mismatch:
          'Worker "tenant" records "i18n": true and lacks the i18n part\'s edge/workers/tenant/src/i18n/render.ts.',
        fix: 'Run `create-gco-app add i18n tenant`, which writes the missing pieces.',
      },
    ]);
    await mkdir(path.dirname(at(localized, 'src/i18n/render.ts')), { recursive: true });
    await writeFile(at(localized, 'src/i18n/render.ts'), '');
    expect(await checkProject(localized, await readManifest(localized))).toEqual([]);

    const plain = await hostProject(classes);
    await mkdir(path.dirname(at(plain, 'src/i18n/render.ts')), { recursive: true });
    await writeFile(at(plain, 'src/i18n/render.ts'), '');
    expect((await checkProject(plain, await readManifest(plain))).map((m) => m.mismatch)).toEqual([
      'Worker "tenant" holds the i18n part (edge/workers/tenant/src/i18n/render.ts), and .gco.spec.json does not ' +
        'record "i18n": true for it.',
    ]);
  });
});
