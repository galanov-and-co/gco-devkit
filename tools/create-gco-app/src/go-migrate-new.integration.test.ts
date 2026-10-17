/**
 * Both migration generators a scaffold ships write the name gco-doctor's db-structure rule requires,
 * `<version>_<schema>__<description>.sql`: the Go service's `make migrate-new` and the database
 * package's `postgres-migrate new`. `goose create`, which both called before, rewrote the name's `__`
 * to `_`, so every migration either made was refused by the scaffold's own pre-push `gco-doctor`.
 *
 * Each test works on its own copy of one scaffold, so none depends on another or on their order.
 */

import { spawnSync } from 'node:child_process';
import { cp, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readManifest as readDoctorManifest } from '../../gco-doctor/src/manifest.js';
import { dbStructureRule } from '../../gco-doctor/src/rules/db-structure.js';
import { MIGRATION_TEMPLATE, newMigration } from '../../postgres-migrate/src/new.js';
import { addSchema } from './add.js';
import { createProject } from './create.js';

let scratch: string;
/** The scaffold every test copies: a Go service bound to database `main`, with schemas `main` and `billing`. */
let baseDir: string;
let copies = 0;

/** A fresh copy of the base scaffold, with its paths. */
async function freshProject() {
  const projectDir = path.join(scratch, `app-${++copies}`);
  await cp(baseDir, projectDir, { recursive: true });
  const dbRoot = path.join(projectDir, 'server', 'postgres', 'main');
  const migrationsOf = (schema: string): string => path.join(dbRoot, schema, 'migrations');
  return {
    projectDir,
    dbRoot,
    migrationsOf,
    sqlFiles: async (schema: string): Promise<string[]> =>
      (await readdir(migrationsOf(schema))).filter((f) => f.endsWith('.sql')).sort(),
    migrateNew: (...vars: string[]) =>
      spawnSync('make', ['-s', 'migrate-new', ...vars], { cwd: path.join(projectDir, 'server', 'api'), encoding: 'utf-8' }),
    /** Every file under the database package, so a refusal can be shown to have written nothing anywhere. */
    packageFiles: async (): Promise<string[]> => (await readdir(dbRoot, { recursive: true })).sort(),
  };
}

/** The versions of a schema's migrations, in the order their file names sort. */
const versionsOf = (files: string[]): bigint[] => files.map((f) => BigInt(/^(\d+)_/.exec(f)![1]!));

const SCHEMA_REFUSALS = ['Billing', '1billing', '_billing', 'bill-ing', '../billing', 'billing/x', 'bil ling'];

beforeAll(async () => {
  scratch = await mkdtemp(path.join(tmpdir(), 'cga-migrate-new-'));
  baseDir = path.join(scratch, 'base');
  await createProject({
    projectName: 'app',
    org: 'test-org',
    domain: 'app.example.com',
    targetDir: baseDir,
    components: { go: ['api'] },
    databases: { postgres: ['main'] },
    install: false,
    git: false,
    seedWiki: false,
  });
  await addSchema('main', 'billing', { projectRoot: baseDir });
});

afterAll(async () => {
  await rm(scratch, { recursive: true, force: true });
});

describe('the migration generators write the name gco-doctor requires', () => {
  it("make migrate-new writes <version>_<schema>__<description>.sql with goose's template", async () => {
    const p = await freshProject();
    const result = p.migrateNew('SCHEMA=main', 'NAME=create_users');
    expect(result.status, result.stdout + result.stderr).toBe(0);

    const files = await p.sqlFiles('main');
    expect(files).toHaveLength(1);
    expect(files[0]).toMatch(/^\d{14}_main__create_users\.sql$/);
    expect(result.stdout.trim()).toBe(`created ../../server/postgres/main/main/migrations/${files[0]}`);
    expect(await readFile(path.join(p.migrationsOf('main'), files[0]!), 'utf-8')).toBe(MIGRATION_TEMPLATE);
  });

  it('postgres-migrate new writes the same shape in the scaffolded package', async () => {
    const p = await freshProject();
    const file = newMigration(p.dbRoot, 'billing', ['add', 'index']);
    expect(path.basename(file)).toMatch(/^\d{14}_billing__add_index\.sql$/);
    expect(await p.sqlFiles('billing')).toEqual([path.basename(file)]);
  });

  it('both take one past the newest of several versions newer than the clock, whatever order they list in', async () => {
    // Seeded ahead of the clock, so the result is the same in any second: one past the newest seed.
    // Several versions, the newest neither first nor last by name, and one of fewer digits, which sorts
    // last by name and first by number: only the numeric maximum gives 20991231000010.
    const p = await freshProject();
    for (const seed of ['20991231000001_billing__a', '20991231000009_billing__c', '20991231000005_billing__b', '3_billing__old']) {
      await writeFile(path.join(p.migrationsOf('billing'), `${seed}.sql`), MIGRATION_TEMPLATE);
    }
    const first = p.migrateNew('SCHEMA=billing', 'NAME=create_invoices');
    expect(first.status, first.stdout + first.stderr).toBe(0);
    const second = p.migrateNew('SCHEMA=billing', 'NAME=add_totals');
    expect(second.status, second.stdout + second.stderr).toBe(0);
    const third = path.basename(newMigration(p.dbRoot, 'billing', ['add', 'index']));
    const fourth = p.migrateNew('SCHEMA=billing', 'NAME=add_notes');
    expect(fourth.status, fourth.stdout + fourth.stderr).toBe(0);

    const written = (await p.sqlFiles('billing')).filter((f) => !/__(a|b|c|old)\.sql$/.test(f));
    expect(written).toEqual([
      '20991231000010_billing__create_invoices.sql',
      '20991231000011_billing__add_totals.sql',
      '20991231000012_billing__add_index.sql',
      '20991231000013_billing__add_notes.sql',
    ]);
    expect(third).toBe('20991231000012_billing__add_index.sql');
    expect(versionsOf(written)).toEqual([20991231000010n, 20991231000011n, 20991231000012n, 20991231000013n]);
  });

  it('make migrate-new refuses a name or schema it cannot write, and writes nothing', async () => {
    const p = await freshProject();
    const before = await p.packageFiles();
    const cases: [string[], string][] = [
      [['SCHEMA=main'], 'usage: make migrate-new SCHEMA=<schema> NAME=<description>'],
      [['SCHEMA=main', 'NAME=add-index'], 'migrate-new: NAME "add-index" may hold only letters, digits and _'],
      [
        ['SCHEMA=audit', 'NAME=x'],
        'migrate-new: ../../server/postgres/main/audit/migrations does not exist. Add the schema first (create-gco-app add schema).',
      ],
      ...SCHEMA_REFUSALS.map((schema): [string[], string] => [
        [`SCHEMA=${schema}`, 'NAME=x'],
        `migrate-new: SCHEMA "${schema}" is not a schema name: lowercase letters, digits and _, starting with a letter`,
      ]),
    ];
    for (const [vars, message] of cases) {
      const result = p.migrateNew(...vars);
      expect(result.status, vars.join(' ')).not.toBe(0);
      expect(result.stdout.trim(), vars.join(' ')).toBe(message);
    }
    expect(await p.packageFiles()).toEqual(before);
  });

  it('postgres-migrate new refuses a schema that is not a schema name, and writes nothing', async () => {
    const p = await freshProject();
    const before = await p.packageFiles();
    for (const schema of SCHEMA_REFUSALS) {
      expect(() => newMigration(p.dbRoot, schema, ['x']), schema).toThrow(
        `new: schema "${schema}" is not a schema name: lowercase letters, digits and _, starting with a letter`,
      );
    }
    expect(await p.packageFiles()).toEqual(before);
  });

  it("gco-doctor's db-structure rule accepts every migration both generators wrote", async () => {
    const p = await freshProject();
    for (const [schema, name] of [['main', 'create_users'], ['billing', 'create_invoices'], ['billing', 'add_totals']]) {
      const result = p.migrateNew(`SCHEMA=${schema}`, `NAME=${name}`);
      expect(result.status, result.stdout + result.stderr).toBe(0);
    }
    newMigration(p.dbRoot, 'billing', ['add', 'index']);
    newMigration(p.dbRoot, 'main', ['add', 'email']);
    // §6.4 no-op guard: the rule has migrations to read in both schemas.
    expect((await p.sqlFiles('main')).length).toBe(2);
    expect((await p.sqlFiles('billing')).length).toBe(3);
    expect(await dbStructureRule.run(p.projectDir, await readDoctorManifest(p.projectDir))).toEqual([]);
  });

  it('the rule refuses the name goose create wrote', async () => {
    // The pre-fix shape: goose create made `main__seed` into `main_seed`. The rule must still refuse it.
    const p = await freshProject();
    await writeFile(path.join(p.migrationsOf('main'), '20260101000000_main_seed.sql'), MIGRATION_TEMPLATE);
    const results = await dbStructureRule.run(p.projectDir, await readDoctorManifest(p.projectDir));
    expect(results.map((r) => r.message)).toEqual([
      'Migration filename "20260101000000_main_seed.sql" does not match {id}_main__{description}.sql',
    ]);
  });
});
