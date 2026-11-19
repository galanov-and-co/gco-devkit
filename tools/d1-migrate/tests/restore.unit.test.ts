/**
 * The record, restore and failure handling of `generate()` with a stand-in for drizzle-kit
 * that writes chosen files, exits with a chosen code and prints a chosen stderr.
 *
 * The stand-in writes migrations captured from the pinned drizzle-kit 0.31.11 with the
 * template's config (tests/fixtures/captured): `accepted` is a rebuild alone (a not-null
 * dropped), which the guard accepts; `refused` is an add with rebuild, which it refuses. Each
 * holds `before/` (the migrations directory after the first migration) and `after/` (the
 * directory as drizzle-kit left it after the second).
 */
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

import { generate, type DrizzleKitRun } from '../src/generate.js';
import { findUnnamedSnapshot } from '../src/rebuild-guard.js';
import { cleanupDbs, FIXTURES, makeDb, PACKAGE_DIR, treeHash, type Db } from './helpers.js';

afterAll(cleanupDbs);

const CAPTURED = path.join(FIXTURES, 'captured');

function seed(kind: 'accepted' | 'refused'): Db {
  const db = makeDb();
  cpSync(path.join(CAPTURED, kind, 'before'), db.migrationsDir(), { recursive: true });
  writeFileSync(path.join(db.schemaDir(), 'schema.ts'), '// the stand-in reads no schema\n');
  return db;
}

/** A stand-in that copies `after/` over the migrations directory, then exits as told. */
function standIn(kind: 'accepted' | 'refused', status: number, stderr = '') {
  let calls = 0;
  const runner = (dir: string): Promise<DrizzleKitRun> => {
    calls++;
    cpSync(path.join(CAPTURED, kind, 'after'), path.join(dir, 'migrations'), { recursive: true });
    return Promise.resolve({ status, stderr });
  };
  return { runner, calls: () => calls };
}

async function gen(db: Db, runner: (dir: string) => Promise<DrizzleKitRun>): Promise<{ code: number; output: string }> {
  const lines: string[] = [];
  const code = await generate(db.root, { runDrizzleKit: runner, writeError: (t) => lines.push(t), writeOut: () => undefined });
  return { code, output: lines.join('\n') };
}

describe('refused run', () => {
  it('restores a snapshot drizzle-kit overwrote in the same second, and the journal bytes', async () => {
    const db = seed('refused');
    const before = treeHash(db.schemaDir());
    const after = path.join(CAPTURED, 'refused', 'after');
    const journal = JSON.parse(readFileSync(path.join(after, 'meta', '_journal.json'), 'utf8')) as {
      entries: { tag: string }[];
    };
    const [first, second] = journal.entries;
    const prefix = String(first?.tag).split('_')[0] ?? '';
    const sameSecondTag = `${prefix}_${String(second?.tag).split('_').slice(1).join('_')}`;
    const newSnapshot = readFileSync(
      path.join(after, 'meta', `${String(second?.tag).split('_')[0]}_snapshot.json`),
    );
    const runner = (dir: string): Promise<DrizzleKitRun> => {
      const migrations = path.join(dir, 'migrations');
      if (second) second.tag = sameSecondTag;
      writeFileSync(path.join(migrations, 'meta', '_journal.json'), JSON.stringify(journal, null, 2));
      writeFileSync(path.join(migrations, `${sameSecondTag}.sql`), readFileSync(path.join(after, readdirSync(after).filter((f) => f.endsWith('.sql')).sort()[1] ?? '')));
      writeFileSync(path.join(migrations, 'meta', `${prefix}_snapshot.json`), newSnapshot);
      return Promise.resolve({ status: 0, stderr: '' });
    };
    const result = await gen(db, runner);
    expect(result.code).toBe(1);
    expect(result.output).toContain('`users` is rebuilt and fills `x`');
    expect(treeHash(db.schemaDir())).toEqual(before);
  });

  it('removes a meta/ directory drizzle-kit created', async () => {
    const db = makeDb();
    writeFileSync(path.join(db.schemaDir(), 'schema.ts'), '// stand-in\n');
    const before = treeHash(db.schemaDir());
    expect(Object.keys(before)).not.toContain('migrations/meta/');
    const result = await gen(db, standIn('refused', 0).runner);
    expect(result.code).toBe(1);
    expect(treeHash(db.schemaDir())).toEqual(before);
  });

  it('a journal idx that is not a whole number is unrecognised', async () => {
    const db = seed('accepted');
    const before = treeHash(db.schemaDir());
    let tag = '';
    const runner = (dir: string): Promise<DrizzleKitRun> => {
      const migrations = path.join(dir, 'migrations');
      cpSync(path.join(CAPTURED, 'accepted', 'after'), migrations, { recursive: true });
      const file = path.join(migrations, 'meta', '_journal.json');
      const journal = JSON.parse(readFileSync(file, 'utf8')) as { entries: { idx: unknown; tag: string }[] };
      const last = journal.entries.at(-1);
      if (last) {
        last.idx = 'one';
        tag = last.tag;
      }
      writeFileSync(file, JSON.stringify(journal, null, 2));
      return Promise.resolve({ status: 0, stderr: '' });
    };
    const result = await gen(db, runner);
    expect(result.code).toBe(1);
    expect(result.output).toBe(
      [
        `d1-migrate: cannot check public/migrations/${tag}.sql: a migration this check cannot read`,
        '  its journal entry has idx "one", which is not a whole number',
        'Nothing was written for public. Open an issue on galanov-and-co/gco-devkit with this message.',
      ].join('\n'),
    );
    expect(treeHash(db.schemaDir())).toEqual(before);
  });

  it('two new journal entries are unrecognised', async () => {
    const db = makeDb();
    writeFileSync(path.join(db.schemaDir(), 'schema.ts'), '// stand-in\n');
    const before = treeHash(db.schemaDir());
    const result = await gen(db, standIn('accepted', 0).runner);
    expect(result.code).toBe(1);
    expect(result.output).toMatch(/^d1-migrate: cannot check public\/migrations\/\S+\.sql: a migration this check cannot read\n  more than one new journal entry\nNothing was written for public\. Open an issue on galanov-and-co\/gco-devkit with this message\.$/);
    expect(treeHash(db.schemaDir())).toEqual(before);
  });
});

describe('drizzle-kit exit and stderr', () => {
  it('exits 2 after writing files: tree unchanged, d1-migrate exits 2', async () => {
    const db = seed('accepted');
    const before = treeHash(db.schemaDir());
    const result = await gen(db, standIn('accepted', 2).runner);
    expect(result.code).toBe(2);
    expect(result.output).toBe('d1-migrate: drizzle-kit failed for public\nNothing was written for public.');
    expect(treeHash(db.schemaDir())).toEqual(before);
  });

  for (const line of [
    'Error: Interactive prompts require a TTY terminal (process.stdin.isTTY or process.stdout.isTTY is false).',
    "SyntaxError: Unexpected token '<', \"<<<<<<< HEAD\" is not valid JSON",
    "Error [ERR_PACKAGE_PATH_NOT_EXPORTED]: Package subpath './nope' is not defined by \"exports\"",
  ]) {
    it(`exits 0 with "${line.slice(0, 40)}…" on stderr: tree unchanged, d1-migrate exits 1`, async () => {
      const db = seed('accepted');
      const before = treeHash(db.schemaDir());
      const result = await gen(db, standIn('accepted', 0, `${line}\n    at stack (file.js:1:1)\n`).runner);
      expect(result.code).toBe(1);
      expect(result.output.startsWith('d1-migrate: drizzle-kit failed for public\nNothing was written for public.')).toBe(true);
      expect(result.output.includes('interactive terminal')).toBe(line.startsWith('Error: Interactive'));
      expect(treeHash(db.schemaDir())).toEqual(before);
    });
  }

  it('exits 0 with only a deprecation warning naming an error type: the migration kept, exit 0', async () => {
    const db = seed('accepted');
    const stand = standIn('accepted', 0, '(node:1) [DEP0999] DeprecationWarning: the FooError: option is deprecated\n');
    const result = await gen(db, stand.runner);
    expect(result.code).toBe(0);
    const expected = treeHash(path.join(CAPTURED, 'accepted', 'after'));
    const migrations = Object.fromEntries(
      Object.entries(treeHash(db.schemaDir()))
        .filter(([rel]) => rel.startsWith('migrations/'))
        .map(([rel, hash]) => [rel.slice('migrations/'.length), hash]),
    );
    delete migrations[''];
    expect(migrations).toEqual(expected);
  });
});

describe('unnamed snapshot', () => {
  function meta(files: Record<string, string>): string {
    const db = makeDb();
    mkdirSync(path.join(db.migrationsDir(), 'meta'), { recursive: true });
    for (const [name, text] of Object.entries(files)) writeFileSync(path.join(db.migrationsDir(), 'meta', name), text);
    return db.migrationsDir();
  }
  const journal = JSON.stringify({ entries: [{ idx: 0, tag: '0000_first', breakpoints: true }] });
  it('gives no verdict on an absent and on an unparseable journal', () => {
    expect(findUnnamedSnapshot(meta({ '0000_snapshot.json': '{}' }))).toBeUndefined();
    expect(findUnnamedSnapshot(meta({ '0000_snapshot.json': '{}', '_journal.json': '<<<<<<< HEAD' }))).toBeUndefined();
  });
  it('passes a snapshot its entry names, and names a 0000_snapshot.json.orig that sorts last', () => {
    expect(findUnnamedSnapshot(meta({ '0000_snapshot.json': '{}', '_journal.json': journal }))).toBeUndefined();
    expect(
      findUnnamedSnapshot(meta({ '0000_snapshot.json': '{}', '0000_snapshot.json.orig': '{}', '_journal.json': journal })),
    ).toBe('0000_snapshot.json.orig');
    expect(findUnnamedSnapshot(meta({ '0000_snapshot.json': '{}', '0001_snapshot.json': '{}', '_journal.json': journal }))).toBe(
      '0001_snapshot.json',
    );
  });
});

describe('package export', () => {
  it('@galanov-and-co/d1-migrate/rebuild-guard exports the check and the tree functions from dist/', () => {
    const script = [
      "const m = await import('@galanov-and-co/d1-migrate/rebuild-guard');",
      "console.log(['checkFills', 'checkMigration', 'recordTree', 'restoreTree', 'findUnnamedSnapshot'].map((n) => typeof m[n]).join(','));",
    ].join('\n');
    const run = spawnSync(process.execPath, ['--input-type=module', '-e', script], { cwd: PACKAGE_DIR, encoding: 'utf8' });
    expect(run.stderr).toBe('');
    expect(run.stdout.trim()).toBe('function,function,function,function,function');
    const types = readFileSync(path.join(PACKAGE_DIR, 'dist', 'rebuild-guard.d.ts'), 'utf8');
    for (const name of ['checkFills', 'checkMigration', 'findUnnamedSnapshot', 'recordTree', 'restoreTree']) expect(types).toContain(name);
  });
});
