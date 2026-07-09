import { mkdir, rm, writeFile, readFile } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { describe, it, expect, afterEach } from 'vitest';
import { readManifest } from './read.js';
import type { DatabaseResource } from './read.js';
import { appendDatabase, appendSchemaToDatabase } from './write.js';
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
    const updated = await appendSchemaToDatabase(dir, manifest, 'main', 'billing');

    // Returned manifest has both schemas
    expect(updated.spec.databases[0]?.schemas).toEqual(['auth', 'billing']);

    // Persisted to disk
    const persisted = (await readSpec(dir)) as { databases: DatabaseResource[] };
    expect(persisted.databases[0]?.schemas).toEqual(['auth', 'billing']);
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
      appendSchemaToDatabase(dir, manifest, 'nonexistent', 'schema1'),
    ).rejects.toThrow('No database named "nonexistent"');
  });
});
