/**
 * Both local migration paths a scaffold ships default to the dev stack's database: the Go service's
 * `make migrate-up` (the Makefile's `DB_URL`) and the database package's `postgres-migrate local` and
 * `status` (`pnpm db:migrate:local`, `pnpm db:status`). That is the role, password, database and host
 * port the scaffold's own compose.yaml gives the Postgres service. The default stays a default:
 * `DB_URL` wins. The expected URL is read off compose.yaml, not off the code that renders or computes
 * it, and postgres-migrate runs from its real CLI source against a goose stub that prints the URL.
 */

import { spawnSync } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addBinding, addDatabase } from './add.js';
import { createProject } from './create.js';

interface PostgresService {
  ports: string[];
  environment: { POSTGRES_DB: string; POSTGRES_USER: string; POSTGRES_PASSWORD: string };
}

let scratch: string;
/** A directory holding a `goose` that prints the URL it was given (`GOOSE_DBSTRING`) and exits 0. */
let stubBin: string;
const POSTGRES_MIGRATE_CLI = path.resolve(import.meta.dirname, '../../postgres-migrate/src/cli.ts');
const TSX = path.resolve(import.meta.dirname, '../node_modules/.bin/tsx');
/** A makefile that only prints DB_URL, read after the service's: macOS make 3.81 has no --eval. */
let printMakefile: string;

/** The URL compose.yaml's `postgres-<db>` service answers on from the host, with the port var unset or set. */
async function composeHostUrl(projectDir: string, db: string, portOverride?: string): Promise<{ url: string; portVar: string }> {
  const compose = parseYaml(await readFile(path.join(projectDir, 'compose.yaml'), 'utf-8')) as {
    services: Record<string, PostgresService>;
  };
  const service = compose.services[`postgres-${db}`];
  expect(service, `compose.yaml has no postgres-${db} service`).toBeDefined();
  expect(service!.ports).toHaveLength(1);
  const published = /^\$\{(HOST_[A-Z0-9_]+_PORT):-(\d+)\}:5432$/.exec(service!.ports[0]!);
  expect(published, service!.ports[0]).not.toBeNull();
  const [, portVar, defaultPort] = published!;
  const { POSTGRES_USER: user, POSTGRES_PASSWORD: password, POSTGRES_DB: database } = service!.environment;
  return {
    url: `postgres://${user}:${password}@localhost:${portOverride ?? defaultPort}/${database}?sslmode=disable`,
    portVar: portVar!,
  };
}

/** `DB_URL` as make resolves it in the service directory, under exactly `env` and `vars`. */
function makeDbUrl(serviceDir: string, env: Record<string, string> = {}, vars: string[] = []): string {
  const result = spawnSync(
    'make',
    ['-s', '--no-print-directory', '-f', 'Makefile', '-f', printMakefile, ...vars, 'print-db-url'],
    { cwd: serviceDir, encoding: 'utf-8', env: { PATH: process.env['PATH'] ?? '', ...env } },
  );
  expect(result.status, result.stdout + result.stderr).toBe(0);
  return result.stdout.trim();
}

/** `postgres-migrate <command>` in the database package, under exactly `env`; the URLs goose got. */
function postgresMigrate(packageDir: string, command: string, env: Record<string, string> = {}) {
  const result = spawnSync(TSX, [POSTGRES_MIGRATE_CLI, command], {
    cwd: packageDir,
    encoding: 'utf-8',
    env: { PATH: `${stubBin}:${process.env['PATH'] ?? ''}`, HOME: process.env['HOME'] ?? '', ...env },
  });
  const urls = [...result.stdout.matchAll(/^goose-stub GOOSE_DBSTRING=(.*)$/gm)].map((m) => m[1]);
  return { status: result.status, urls, output: result.stdout + result.stderr };
}

const cases: { title: string; db: string; scaffold: (projectDir: string) => Promise<void> }[] = [
  {
    title: 'create, with the database bound at create',
    db: 'main',
    scaffold: async (projectDir) => {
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
    },
  },
  {
    title: 'add database, then add binding',
    db: 'core',
    scaffold: async (projectDir) => {
      await createProject({
        projectName: 'app',
        org: 'test-org',
        domain: 'app.example.com',
        targetDir: projectDir,
        components: { go: ['api'] },
        databases: {},
        install: false,
        git: false,
        seedWiki: false,
      });
      await addDatabase('postgres', 'core', { projectRoot: projectDir });
      await addBinding('api', 'core', { projectRoot: projectDir });
    },
  },
];

beforeAll(async () => {
  scratch = await mkdtemp(path.join(tmpdir(), 'cga-db-url-'));
  printMakefile = path.join(scratch, 'print-db-url.mk');
  await writeFile(printMakefile, 'print-db-url:\n\t@echo "$(DB_URL)"\n');
  stubBin = path.join(scratch, 'bin');
  await mkdir(stubBin);
  await writeFile(
    path.join(stubBin, 'goose'),
    '#!/bin/sh\n[ "$1" = --version ] && exit 0\necho "goose-stub GOOSE_DBSTRING=$GOOSE_DBSTRING"\n',
    { mode: 0o755 },
  );
});

afterAll(async () => {
  await rm(scratch, { recursive: true, force: true });
});

describe.each(cases)("the Go Makefile's DB_URL default is the dev stack's database ($title)", ({ title, db, scaffold }) => {
  let projectDir: string;
  const serviceDir = (): string => path.join(projectDir, 'server', 'api');

  beforeAll(async () => {
    projectDir = path.join(scratch, title.replace(/\W+/g, '-'));
    await scaffold(projectDir);
  });

  it("is compose.yaml's role, password, database and default host port", async () => {
    const { url } = await composeHostUrl(projectDir, db);
    expect(makeDbUrl(serviceDir())).toBe(url);
  });

  it("follows the host port variable compose publishes on", async () => {
    const { url, portVar } = await composeHostUrl(projectDir, db, '6543');
    expect(makeDbUrl(serviceDir(), { [portVar]: '6543' })).toBe(url);
  });

  it('gives way to DB_URL from the command line or the environment', () => {
    const other = 'postgres://someone:secret@db.internal:5433/elsewhere?sslmode=require';
    expect(makeDbUrl(serviceDir(), {}, [`DB_URL=${other}`])).toBe(other);
    expect(makeDbUrl(serviceDir(), { DB_URL: other })).toBe(other);
  });
});

describe.each(cases)("postgres-migrate's local database is the dev stack's database ($title)", ({ title, db, scaffold }) => {
  let projectDir: string;
  const packageDir = (): string => path.join(projectDir, 'server', 'postgres', db);

  beforeAll(async () => {
    projectDir = path.join(scratch, `pm-${title.replace(/\W+/g, '-')}`);
    await scaffold(projectDir);
  });

  it("is compose.yaml's role, password, database and default host port, for status and local", async () => {
    const { url } = await composeHostUrl(projectDir, db);
    const status = postgresMigrate(packageDir(), 'status');
    expect(status.status, status.output).toBe(0);
    expect(status.urls).toEqual([url]);
    // `local` runs goose only for a schema with a migration.
    await writeFile(path.join(packageDir(), db, 'migrations', `20260101000000_${db}__seed.sql`), '-- +goose Up\n');
    const local = postgresMigrate(packageDir(), 'local');
    expect(local.status, local.output).toBe(0);
    expect(local.urls).toEqual([url]);
  });

  it('follows the host port variable compose publishes on', async () => {
    const { url, portVar } = await composeHostUrl(projectDir, db, '6543');
    const status = postgresMigrate(packageDir(), 'status', { [portVar]: '6543' });
    expect(status.status, status.output).toBe(0);
    expect(status.urls).toEqual([url]);
  });

  it('gives way to DB_URL', () => {
    const other = 'postgres://someone:secret@db.internal:5433/elsewhere?sslmode=require';
    const status = postgresMigrate(packageDir(), 'status', { DB_URL: other });
    expect(status.status, status.output).toBe(0);
    expect(status.urls).toEqual([other]);
  });

  it('refuses, naming DB_URL, in a package that does not say which database it is, and runs no goose', async () => {
    const renamed = path.join(scratch, `pm-renamed-${db}`);
    await cp(packageDir(), renamed, { recursive: true });
    const manifest = JSON.parse(await readFile(path.join(renamed, 'package.json'), 'utf-8')) as { name: string };
    await writeFile(path.join(renamed, 'package.json'), JSON.stringify({ ...manifest, name: 'billing-db' }));
    const status = postgresMigrate(renamed, 'status');
    expect(status.status).toBe(1);
    expect(status.urls).toEqual([]);
    expect(status.output).toContain(
      `DB_URL is not set, and ${path.join(await realpath(renamed), 'package.json')} does not name a scaffolded database package (@postgres/<db>), so the dev database is unknown. Set DB_URL to the database to migrate.`,
    );
  });
});
