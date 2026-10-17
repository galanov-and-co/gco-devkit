/**
 * Both migration generators a scaffold ships write the name gco-doctor's db-structure rule requires,
 * `<version>_<schema>__<description>.sql`: the Go service's `make migrate-new` and the database
 * package's `postgres-migrate new`. `goose create`, which both called before, rewrites the name's `__`
 * to `_`, so every migration either made was refused by the scaffold's own pre-push `gco-doctor`.
 */

import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readManifest as readDoctorManifest } from '../../gco-doctor/src/manifest.js';
import { dbStructureRule } from '../../gco-doctor/src/rules/db-structure.js';
import { MIGRATION_TEMPLATE, newMigration } from '../../postgres-migrate/src/new.js';
import { addSchema } from './add.js';
import { createProject } from './create.js';

let scratch: string;
let projectDir: string;
const serviceDir = (): string => path.join(projectDir, 'server', 'api');
const migrationsOf = (schema: string): string => path.join(projectDir, 'server', 'postgres', 'main', schema, 'migrations');
const sqlFiles = async (schema: string): Promise<string[]> =>
  (await readdir(migrationsOf(schema))).filter((f) => f.endsWith('.sql')).sort();
const migrateNew = (...vars: string[]) =>
  spawnSync('make', ['-s', 'migrate-new', ...vars], { cwd: serviceDir(), encoding: 'utf-8' });

beforeAll(async () => {
  scratch = await mkdtemp(path.join(tmpdir(), 'cga-migrate-new-'));
  projectDir = path.join(scratch, 'app');
  await createProject({
    projectName: 'app',
    org: 'test-org',
    domain: 'app.example.com',
    targetDir: projectDir,
    components: { go: ['api'] },
    databases: { postgres: ['main'] },
    install: false,
    git: false,
    seedWiki: false,
  });
  await addSchema('main', 'billing', { projectRoot: projectDir });
});

afterAll(async () => {
  await rm(scratch, { recursive: true, force: true });
});

describe('the migration generators write the name gco-doctor requires', () => {
  it('make migrate-new writes <version>_<schema>__<description>.sql with goose\'s template', async () => {
    const result = migrateNew('SCHEMA=main', 'NAME=create_users');
    expect(result.status, result.stdout + result.stderr).toBe(0);

    const files = await sqlFiles('main');
    expect(files).toHaveLength(1);
    expect(files[0]).toMatch(/^\d{14}_main__create_users\.sql$/);
    expect(result.stdout.trim()).toBe(`created ../../server/postgres/main/main/migrations/${files[0]}`);
    expect(await readFile(path.join(migrationsOf('main'), files[0]!), 'utf-8')).toBe(MIGRATION_TEMPLATE);
  });

  it('make migrate-new gives a second migration in the same second the next version', async () => {
    for (const name of ['create_invoices', 'add_totals']) {
      const result = migrateNew('SCHEMA=billing', `NAME=${name}`);
      expect(result.status, result.stdout + result.stderr).toBe(0);
    }
    const [first, second] = (await sqlFiles('billing')).map((f) => /^(\d+)_billing__(\w+)\.sql$/.exec(f)!);
    expect(BigInt(second![1]!)).toBeGreaterThan(BigInt(first![1]!));
    expect([first![2], second![2]]).toEqual(['create_invoices', 'add_totals']);
  });

  it('postgres-migrate new writes the same shape in the scaffolded package', async () => {
    const file = newMigration(path.join(projectDir, 'server', 'postgres', 'main'), 'billing', ['add', 'index']);
    expect(path.basename(file)).toMatch(/^\d{14}_billing__add_index\.sql$/);
    expect(await sqlFiles('billing')).toHaveLength(3);
  });

  it('make migrate-new refuses a name or schema it cannot write, and writes nothing', async () => {
    const before = [...(await sqlFiles('main')), ...(await sqlFiles('billing'))];
    const cases: [string[], string][] = [
      [['SCHEMA=main'], 'usage: make migrate-new SCHEMA=<schema> NAME=<description>'],
      [['SCHEMA=main', 'NAME=add-index'], 'migrate-new: NAME "add-index" may hold only letters, digits and _'],
      [
        ['SCHEMA=audit', 'NAME=x'],
        'migrate-new: ../../server/postgres/main/audit/migrations does not exist. Add the schema first (create-gco-app add schema).',
      ],
    ];
    for (const [vars, message] of cases) {
      const result = migrateNew(...vars);
      expect(result.status, vars.join(' ')).not.toBe(0);
      expect(result.stdout.trim(), vars.join(' ')).toBe(message);
    }
    expect([...(await sqlFiles('main')), ...(await sqlFiles('billing'))]).toEqual(before);
  });

  it("gco-doctor's db-structure rule accepts every migration both generators wrote", async () => {
    // §6.4 no-op guard: the rule has migrations to read in both schemas.
    expect((await sqlFiles('main')).length + (await sqlFiles('billing')).length).toBe(4);
    const results = await dbStructureRule.run(projectDir, await readDoctorManifest(projectDir));
    expect(results).toEqual([]);
  });

  it('a migration goose create names is the one the rule refuses', async () => {
    // The pre-fix shape, as goose v3.24.0 writes `main__seed`: the rule must still refuse it.
    execFileSync('cp', [
      path.join(migrationsOf('main'), (await sqlFiles('main'))[0]!),
      path.join(migrationsOf('main'), '20260101000000_main_seed.sql'),
    ]);
    const results = await dbStructureRule.run(projectDir, await readDoctorManifest(projectDir));
    expect(results.map((r) => r.message)).toEqual([
      'Migration filename "20260101000000_main_seed.sql" does not match {id}_main__{description}.sql',
    ]);
  });
});
