import { mkdir, rm, writeFile, readFile } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { describe, it, expect, afterEach } from 'vitest';
import { readManifest, DEFAULT_I18N } from './read.js';
import type { DatabaseResource, I18nConfig } from './read.js';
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

// ─── i18n declaration ─────────────────────────────────────────────────────────

describe('readManifest — i18n declaration', () => {
  it('reads the i18n block from the spec when present', async () => {
    const dir = makeTmpDir();
    tempDirs.push(dir);
    await mkdir(dir, { recursive: true });

    const i18n: I18nConfig = { defaultLocale: 'de', locales: ['de', 'en', 'pt-BR'] };
    await writeSpec(dir, {
      name: 'i18n-project',
      org: 'my-org',
      domain: 'example.com',
      i18n,
      components: [],
      databases: [],
    });
    await writePkg(dir, 'i18n-project');

    const manifest = await readManifest(dir);
    expect(manifest.spec.i18n).toEqual(i18n);
  });

  // Every project scaffolded before the i18n contract has NO `i18n` key. Reading
  // one must yield the single-locale default, never throw — `gco add` against an
  // existing project reads the manifest first.
  it('defaults to en/[en] when the key is absent, without throwing', async () => {
    const dir = makeTmpDir();
    tempDirs.push(dir);
    await mkdir(dir, { recursive: true });

    await writeSpec(dir, {
      name: 'legacy',
      org: 'my-org',
      domain: 'example.com',
      components: [],
      databases: [],
      // no i18n key — a pre-contract spec
    });
    await writePkg(dir, 'legacy');

    const manifest = await readManifest(dir);
    expect(manifest.spec.i18n).toEqual({ defaultLocale: 'en', locales: ['en'] });
  });

  // A PRESENT block is read as declared. Repairing it here would hide the defect
  // from `gco-doctor`, the only thing that reports it — and `write.ts` re-emits
  // whatever this returns, so the repair is written back over the user's block
  // with no error and no diff anyone is prompted to read.
  it('does not repair a present-but-empty i18n object', async () => {
    const dir = makeTmpDir();
    tempDirs.push(dir);
    await mkdir(dir, { recursive: true });

    await writeSpec(dir, {
      name: 'empty-i18n',
      org: 'my-org',
      domain: 'example.com',
      i18n: {},
      components: [],
      databases: [],
    });
    await writePkg(dir, 'empty-i18n');

    const manifest = await readManifest(dir);
    expect(manifest.spec.i18n).toEqual({ defaultLocale: '', locales: [] });
  });

  it('does not invent a defaultLocale when only locales is present', async () => {
    const dir = makeTmpDir();
    tempDirs.push(dir);
    await mkdir(dir, { recursive: true });

    await writeSpec(dir, {
      name: 'partial-i18n',
      org: 'my-org',
      domain: 'example.com',
      i18n: { locales: ['de', 'en'] },
      components: [],
      databases: [],
    });
    await writePkg(dir, 'partial-i18n');

    const manifest = await readManifest(dir);
    expect(manifest.spec.i18n).toEqual({ defaultLocale: '', locales: ['de', 'en'] });
  });

  it('does not backfill an empty locales array', async () => {
    const dir = makeTmpDir();
    tempDirs.push(dir);
    await mkdir(dir, { recursive: true });

    await writeSpec(dir, {
      name: 'no-locales',
      org: 'my-org',
      domain: 'example.com',
      i18n: { defaultLocale: 'en', locales: [] },
      components: [],
      databases: [],
    });
    await writePkg(dir, 'no-locales');

    const manifest = await readManifest(dir);
    expect(manifest.spec.i18n).toEqual({ defaultLocale: 'en', locales: [] });
  });

  it('does not drop a non-string locale entry', async () => {
    const dir = makeTmpDir();
    tempDirs.push(dir);
    await mkdir(dir, { recursive: true });

    await writeSpec(dir, {
      name: 'junk-locales',
      org: 'my-org',
      domain: 'example.com',
      i18n: { defaultLocale: 'en', locales: ['en', 42, ''] },
      components: [],
      databases: [],
    });
    await writePkg(dir, 'junk-locales');

    const manifest = await readManifest(dir);
    expect(manifest.spec.i18n.locales).toEqual(['en', '42', '']);
  });

  // The exported default must not be a shared mutable singleton: a caller that
  // pushes onto `locales` would corrupt every later read.
  it('never hands out the DEFAULT_I18N locales array itself', async () => {
    const dir = makeTmpDir();
    tempDirs.push(dir);
    await mkdir(dir, { recursive: true });

    await writeSpec(dir, {
      name: 'aliasing',
      org: 'my-org',
      domain: 'example.com',
      components: [],
      databases: [],
    });
    await writePkg(dir, 'aliasing');

    const manifest = await readManifest(dir);
    expect(manifest.spec.i18n.locales).not.toBe(DEFAULT_I18N.locales);
  });
});

// `write.ts` re-emits a FIXED key set. A key it does not name is destroyed on the
// next `gco add` — which is exactly how `name` was lost once. These are the
// regression guards for `i18n` taking the same route.
describe('writeManifest — i18n survives the round-trip', () => {
  it('preserves a multi-locale i18n block across appendComponent', async () => {
    const dir = makeTmpDir();
    tempDirs.push(dir);
    await mkdir(dir, { recursive: true });

    const i18n: I18nConfig = { defaultLocale: 'en', locales: ['en', 'de'] };
    await writeSpec(dir, {
      name: 'round-trip',
      org: 'my-org',
      domain: 'example.com',
      i18n,
      components: [],
      databases: [],
    });
    await writePkg(dir, 'round-trip');

    const manifest = await readManifest(dir);
    await appendComponent(dir, manifest, {
      name: 'main',
      type: 'frontend',
      path: 'frontend/main',
    });

    const persisted = (await readSpec(dir)) as { i18n?: I18nConfig };
    expect(persisted.i18n).toEqual(i18n);
  });

  // `gco add` used to exit 0 having rewritten a malformed block to
  // `{"defaultLocale":"en","locales":["en"]}` — the user's declaration replaced
  // by a plausible-looking one, with no warning and no diff they are prompted to
  // read. Whatever they declared must survive; `gco-doctor` is what reports it.
  it.each([
    { defaultLocale: 'en', locales: [] },
    { defaultLocale: 'English', locales: ['English'] },
    { defaultLocale: 'pt-br', locales: ['pt-br'] },
  ])('does not rewrite the malformed block %j on add', async (i18n) => {
    const dir = makeTmpDir();
    tempDirs.push(dir);
    await mkdir(dir, { recursive: true });

    await writeSpec(dir, {
      name: 'malformed',
      org: 'my-org',
      domain: 'example.com',
      i18n,
      components: [],
      databases: [],
    });
    await writePkg(dir, 'malformed');

    const manifest = await readManifest(dir);
    await appendComponent(dir, manifest, {
      name: 'notif',
      type: 'worker',
      path: 'edge/workers/notif',
    });

    const persisted = (await readSpec(dir)) as { i18n?: I18nConfig };
    expect(persisted.i18n).toEqual(i18n);
  });

  it('materializes the default i18n block for a pre-contract spec', async () => {
    const dir = makeTmpDir();
    tempDirs.push(dir);
    await mkdir(dir, { recursive: true });

    await writeSpec(dir, {
      name: 'legacy',
      org: 'my-org',
      domain: 'example.com',
      components: [],
      databases: [],
    });
    await writePkg(dir, 'legacy');

    const manifest = await readManifest(dir);
    await appendDatabase(dir, manifest, {
      type: 'd1',
      name: 'main',
      path: 'edge/d1/main',
      schemas: [],
    });

    const persisted = (await readSpec(dir)) as { i18n?: I18nConfig };
    expect(persisted.i18n).toEqual({ defaultLocale: 'en', locales: ['en'] });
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
