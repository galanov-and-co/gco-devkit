import { mkdir, rm, writeFile, readFile } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { describe, it, expect, afterEach } from 'vitest';
import { readManifest, DEFAULT_I18N } from './read.js';
import type { DatabaseResource } from './read.js';
import { appendComponent, appendDatabase, appendSchemaToDatabase } from './write.js';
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
