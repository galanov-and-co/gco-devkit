/**
 * T3 — a scaffolded Postgres database package with two schemas, end to end
 * (portfolio/rules/postgres/schemas-and-migrations.md).
 *
 * One root-only project with the Postgres database `main`, whose first schema is
 * `main`; `add schema main billing` adds the second. Each schema gets one
 * migration that creates a table.
 *
 *  - `db:check` (`postgres-migrate generate --check`) passes once `db:generate`
 *    has written each `schema.sql` and `tables.ts`, and fails on a hand edit
 *    to a `schema.sql`.
 *  - The migration image, whose entrypoint is `postgres-migrate up`, applies
 *    only the schemas named by `--schemas`, as a role that holds no `CREATE`
 *    on the database, reading its URL from `/run/secrets/MIGRATION_DB_URL`.
 *    Phase 3: a migration that creates a schema fails under that role.
 *  - The dev stack's `postgres-migrate-<db>` runs after `schemas-<db>` has
 *    created every schema, and again after a third schema joins an existing
 *    volume.
 *  - The image's goose is the one its installed postgres-migrate pins: with
 *    another release's `goose-version` planted in that package, the image
 *    builds and migrates at the planted version, and a pin that is not one
 *    version fails the build naming the file.
 */

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  addSchemaTo,
  cleanupDir,
  copyScaffold,
  generateViaCreate,
  liveStackProjectName,
  prepareLiveStack,
  requireCapabilities,
  requireTier,
  outsideAnyRepositoryOptions,
  runCommand,
  stopLiveStack,
  Tier,
  type CommandResult,
  type GeneratedScaffold,
} from '../harness/index.js';
import type { Scenario } from '../scenarios.js';

const gate = requireTier(Tier.T3);
const dockerGate = requireCapabilities('docker');
const skip = gate.skip || dockerGate.skip;
const skipReason = (gate.skip ? gate.reason : dockerGate.reason) ?? '';

const SCENARIO: Scenario = {
  slug: 'postgres-database',
  description: 'A root-only project with one Postgres database, for its package, its migration image and its dev stack.',
  components: [],
  databases: [{ type: 'postgres', name: 'main' }],
  isMultiInstance: false,
};

const DB_DIR = path.join('server', 'postgres', 'main');
/** postgres-migrate as the vendoring overlay hands it to the image build (`live-stack.ts`). */
const VENDORED_PIN = path.join('.devkit-vendored', 'galanov-and-co__postgres-migrate', 'goose-version');
/** Another goose release than the one this checkout pins, as a lockfile refresh would install it. */
const PLANTED_GOOSE = 'v3.26.0';
const DEV_DB = 'main_dev';
const MIGRATOR_PASSWORD = 'acceptance_migrator';

/** A goose migration creating one table in `schema`. */
function migration(schema: string, table: string): string {
  return (
    `-- +goose Up\nCREATE TABLE ${schema}.${table} (id integer PRIMARY KEY, body text NOT NULL);\n\n` +
    `-- +goose Down\nDROP TABLE ${schema}.${table};\n`
  );
}

describe('T3 — a Postgres database package with two schemas [T3]', () => {
  let scaffold: GeneratedScaffold | undefined;
  /** A copy of the scaffold without its host install, for the images: `prepareLiveStack` re-locks it. */
  let liveDir: string | undefined;
  let project: string | undefined;

  const projectDir = (): string => scaffold!.projectDir;
  const dbDir = (root: string = projectDir()): string => path.join(root, DB_DIR);

  const pnpm = (args: string[], timeout = 10 * 60_000): Promise<CommandResult> =>
    runCommand('pnpm', args, { cwd: dbDir(), timeout });

  const compose = (args: string[], timeout = 10 * 60_000): Promise<CommandResult> =>
    runCommand('docker', ['compose', '-p', project!, '-f', 'compose.yaml', '-f', 'compose.acceptance.yaml', ...args], {
      cwd: liveDir!,
      timeout,
      env: { COMPOSE_BAKE: 'false' },
    });

  /** One psql statement against the dev database as its superuser `app`; returns the unaligned rows. */
  const psql = async (sql: string): Promise<string> => {
    const result = await compose(
      ['exec', '-T', 'postgres-main', 'psql', '-U', 'app', '-d', DEV_DB, '-v', 'ON_ERROR_STOP=1', '-tAc', sql],
      60_000,
    );
    expect(result.exitCode, `psql ${sql}:\n${result.output}`).toBe(0);
    return result.stdout.trim();
  };

  /** Every `<schema>.<table>` of the dev database outside the system schemas, sorted. */
  const tables = async (): Promise<string[]> => {
    const rows = await psql(
      "SELECT table_schema || '.' || table_name FROM information_schema.tables " +
        "WHERE table_schema NOT IN ('pg_catalog', 'information_schema') ORDER BY 1",
    );
    return rows === '' ? [] : rows.split('\n');
  };

  const writeMigration = async (schema: string, table: string, version: string, root?: string): Promise<void> => {
    const dir = path.join(dbDir(root), schema, 'migrations');
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, `${version}_${schema}__${table}.sql`), migration(schema, table), 'utf-8');
  };

  beforeAll(async () => {
    if (skip) return;
    scaffold = await generateViaCreate(SCENARIO, { generateLockfile: true });
    await addSchemaTo(scaffold, 'main', 'billing');
    const install = await runCommand('pnpm', ['install', '--frozen-lockfile'], {
      cwd: projectDir(),
      timeout: 15 * 60_000,
      ...outsideAnyRepositoryOptions(projectDir()),
    });
    if (install.exitCode !== 0) throw new Error(`pnpm install:\n${install.output.slice(-4000)}`);
    await writeMigration('main', 'notes', '20260101000000');
    await writeMigration('billing', 'invoices', '20260101000001');
  }, 30 * 60_000);

  afterAll(async () => {
    if (project && liveDir) await stopLiveStack(liveDir, project);
    if (liveDir) await cleanupDir(path.dirname(liveDir));
    if (scaffold) await cleanupDir(scaffold.scenarioDir);
  });

  it.skipIf(skip)(`the package names its first schema after the database and holds no deploy-time migrate script (${skipReason})`, async () => {
    const pkg = JSON.parse(await readFile(path.join(dbDir(), 'package.json'), 'utf-8')) as {
      scripts: Record<string, string>;
    };
    expect(Object.keys(pkg.scripts)).not.toContain('db:migrate:staging');
    expect(Object.keys(pkg.scripts)).not.toContain('db:migrate:production');
    expect(pkg.scripts['db:migrate:local']).toBeDefined();
    for (const schema of ['main', 'billing']) {
      await expect(readFile(path.join(dbDir(), schema, 'schema.sql'), 'utf-8')).resolves.toContain(
        `CREATE SCHEMA ${schema};`,
      );
    }
    await expect(readFile(path.join(dbDir(), 'public', 'schema.sql'), 'utf-8')).rejects.toThrow();
  });

  it.skipIf(skip)(
    `db:check passes on the generated files and fails on a hand edit to schema.sql [Phase 2 + 3] (${skipReason})`,
    async () => {
      const generate = await pnpm(['run', 'db:generate']);
      expect(generate.exitCode, `db:generate:\n${generate.output.slice(-3000)}`).toBe(0);

      // Non-vacuity: the generated files carry each schema's table, read off its migration.
      const mainSql = await readFile(path.join(dbDir(), 'main', 'schema.sql'), 'utf-8');
      const billingSql = path.join(dbDir(), 'billing', 'schema.sql');
      const billing = await readFile(billingSql, 'utf-8');
      expect(mainSql).toContain('CREATE TABLE main.notes');
      expect(billing).toContain('CREATE TABLE billing.invoices');
      const tablesTs = await readFile(path.join(dbDir(), 'tables.ts'), 'utf-8');
      expect(tablesTs).toContain('pgSchema("main")');
      expect(tablesTs).toContain('pgSchema("billing")');
      expect(tablesTs).toMatch(/billing\.table\("invoices"/);

      const check = await pnpm(['run', 'db:check']);
      expect(check.exitCode, `db:check:\n${check.output.slice(-3000)}`).toBe(0);
      expect(check.output).toContain('up to date with the migrations');

      await writeFile(billingSql, billing.replace('body text NOT NULL', 'body text'), 'utf-8');
      try {
        const edited = await pnpm(['run', 'db:check']);
        expect(edited.exitCode, `db:check must refuse a hand edit:\n${edited.output}`).not.toBe(0);
        expect(edited.output).toContain('Generated files are stale: billing/schema.sql');
      } finally {
        await writeFile(billingSql, billing, 'utf-8');
      }
    },
    20 * 60_000,
  );

  it.skipIf(skip)(
    `the migration image applies only the schemas it is given, as a role without CREATE on the database [Phase 2 + 3] (${skipReason})`,
    async () => {
      // The package as the test above generated it, without the host's install, which the vendoring
      // overlay's re-lock would trip over.
      liveDir = await copyScaffold(projectDir(), { label: 'postgres-database-live', excludeNodeModules: true });
      project = `${liveStackProjectName(liveDir)}-pgdb`;
      await prepareLiveStack(liveDir);
      const build = await compose(['build', 'postgres-migrate-main']);
      expect(build.exitCode, `build:\n${build.output.slice(-3000)}`).toBe(0);
      const up = await compose(['up', '-d', '--wait', 'postgres-main'], 5 * 60_000);
      expect(up.exitCode, `postgres-main up:\n${up.output.slice(-2000)}`).toBe(0);

      // The platform's half: it creates the schemas and grants the migration role only on them.
      await psql(
        `CREATE ROLE migrator LOGIN PASSWORD '${MIGRATOR_PASSWORD}'; ` +
          `REVOKE CREATE ON DATABASE ${DEV_DB} FROM PUBLIC, migrator; ` +
          'CREATE SCHEMA main; CREATE SCHEMA billing; CREATE SCHEMA rogue; ' +
          'GRANT USAGE, CREATE ON SCHEMA main, billing, rogue TO migrator;',
      );
      expect(await psql(`SELECT has_database_privilege('migrator', '${DEV_DB}', 'CREATE')`)).toBe('f');

      const secrets = path.join(scaffold!.scenarioDir, 'migration-secrets');
      await mkdir(secrets, { recursive: true });
      await writeFile(
        path.join(secrets, 'MIGRATION_DB_URL'),
        `postgres://migrator:${MIGRATOR_PASSWORD}@postgres-main:5432/${DEV_DB}?sslmode=disable\n`,
        { encoding: 'utf-8', mode: 0o644 },
      );
      // The image runs as the hub runs it: `docker run`, its secret file mounted, beside the database. The
      // compose service would mount its own dev URL at the same path.
      const image = `${project}-postgres-migrate-main`;
      const inspect = await runCommand('docker', ['image', 'inspect', '--format', '{{.Id}}', image], { cwd: projectDir(), timeout: 30_000 });
      expect(inspect.exitCode, `the built migration image ${image}:\n${inspect.output}`).toBe(0);
      const container = (await compose(['ps', '-q', 'postgres-main'], 30_000)).stdout.trim();
      const networks = await runCommand(
        'docker',
        ['inspect', '--format', '{{range $name, $_ := .NetworkSettings.Networks}}{{$name}}\n{{end}}', container],
        { cwd: projectDir(), timeout: 30_000 },
      );
      const network = networks.stdout.trim().split('\n')[0];
      expect(network, `postgres-main's network:\n${networks.output}`).toBeTruthy();
      const job = (schemas: string, extra: string[] = []): Promise<CommandResult> =>
        runCommand(
          'docker',
          [
            'run', '--rm', '--network', network!,
            '-v', `${path.join(secrets, 'MIGRATION_DB_URL')}:/run/secrets/MIGRATION_DB_URL:ro`,
            ...extra,
            image, '--schemas', schemas,
          ],
          { cwd: projectDir(), timeout: 5 * 60_000 },
        );

      const run = await job('main');
      expect(run.exitCode, `migration job --schemas main:\n${run.output.slice(-3000)}`).toBe(0);
      expect(run.output).toContain('Applying migrations for schema: main');
      expect(run.output).not.toContain('billing');
      expect(await tables()).toEqual(['main.goose_version', 'main.notes']);

      // Phase 3: under the same role, a migration that creates a schema is refused by Postgres.
      const rogue = path.join(scaffold!.scenarioDir, 'rogue');
      await mkdir(path.join(rogue, 'migrations'), { recursive: true });
      await writeFile(path.join(rogue, 'schema.sql'), '', 'utf-8');
      await writeFile(
        path.join(rogue, 'migrations', '20260101000002_rogue__schema.sql'),
        '-- +goose Up\nCREATE SCHEMA rogue_extra;\n\n-- +goose Down\nDROP SCHEMA rogue_extra;\n',
        'utf-8',
      );
      const refused = await job('rogue', ['-v', `${rogue}:/app/${DB_DIR}/rogue:ro`]);
      expect(refused.exitCode, `a CREATE SCHEMA migration must fail:\n${refused.output.slice(-3000)}`).not.toBe(0);
      expect(refused.output).toMatch(/permission denied for database/);
      expect(await psql("SELECT count(*) FROM pg_namespace WHERE nspname = 'rogue_extra'")).toBe('0');
    },
    25 * 60_000,
  );

  it.skipIf(skip)(
    `the dev stack migrates every schema schemas-main created, and a schema added to an existing volume [Phase 2] (${skipReason})`,
    async () => {
      const down = await compose(['down', '-v', '--timeout', '10'], 3 * 60_000);
      expect(down.exitCode, `down:\n${down.output.slice(-2000)}`).toBe(0);

      const first = await compose(['run', '--rm', '-T', 'postgres-migrate-main'], 15 * 60_000);
      expect(first.exitCode, `postgres-migrate-main:\n${first.output.slice(-3000)}`).toBe(0);
      expect(await tables()).toEqual([
        'billing.goose_version',
        'billing.invoices',
        'main.goose_version',
        'main.notes',
      ]);

      await addSchemaTo({ ...scaffold!, projectDir: liveDir! }, 'main', 'audit');
      await writeMigration('audit', 'events', '20260101000003', liveDir);
      const rebuild = await compose(['build', 'postgres-migrate-main']);
      expect(rebuild.exitCode, `rebuild:\n${rebuild.output.slice(-3000)}`).toBe(0);
      const second = await compose(['run', '--rm', '-T', 'postgres-migrate-main'], 15 * 60_000);
      expect(second.exitCode, `postgres-migrate-main after add schema:\n${second.output.slice(-3000)}`).toBe(0);
      expect(await tables()).toEqual([
        'audit.events',
        'audit.goose_version',
        'billing.goose_version',
        'billing.invoices',
        'main.goose_version',
        'main.notes',
      ]);
    },
    35 * 60_000,
  );
  it.skipIf(skip)(
    `the image builds the goose its installed postgres-migrate pins, and refuses a pin that is not one version (${skipReason})`,
    async () => {
      const pinFile = path.join(liveDir!, VENDORED_PIN);
      const published = await readFile(pinFile, 'utf-8');
      expect(published.trim(), 'the plant differs from the pin this checkout publishes').not.toBe(PLANTED_GOOSE);
      const image = `${project}-postgres-migrate-main`;
      try {
        await writeFile(pinFile, `${PLANTED_GOOSE}\n`, 'utf-8');
        const build = await compose(['build', 'postgres-migrate-main']);
        expect(build.exitCode, `build at the planted pin:\n${build.output.slice(-3000)}`).toBe(0);
        const version = await runCommand('docker', ['run', '--rm', '--entrypoint', 'goose', image, '--version'], {
          cwd: projectDir(),
          timeout: 60_000,
        });
        expect(version.exitCode, version.output).toBe(0);
        expect(version.stdout.trim()).toBe(`goose version: ${PLANTED_GOOSE}`);
        // postgres-migrate in the image reads the same planted file, so it runs that goose rather than refusing it.
        const migrate = await compose(['run', '--rm', '-T', 'postgres-migrate-main'], 15 * 60_000);
        expect(migrate.exitCode, `postgres-migrate-main at the planted pin:\n${migrate.output.slice(-3000)}`).toBe(0);
        expect(migrate.output).toContain('Applying migrations for schema: main');
        expect(migrate.output).not.toContain('goose on PATH');

        await writeFile(pinFile, `${PLANTED_GOOSE}-rc.1\n`, 'utf-8');
        const refused = await compose(['build', 'postgres-migrate-main']);
        expect(refused.exitCode, `a pin that is not one version must fail the build:\n${refused.output.slice(-3000)}`).not.toBe(0);
        expect(refused.output).toContain(
          'migration image: server/postgres/main/node_modules/@galanov-and-co/postgres-migrate/goose-version holds no goose version',
        );
      } finally {
        await writeFile(pinFile, published, 'utf-8');
      }
    },
    25 * 60_000,
  );
});
