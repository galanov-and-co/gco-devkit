#!/usr/bin/env node
/**
 * Postgres migration runner.
 *
 * Discovers compliant schema directories under the current working directory
 * and applies migrations via goose.
 *
 * Usage: postgres-migrate [local|staging|production|status|new <schema> <description>]
 *
 * Environment variables:
 *   DB_URL              — connection string override for all environments
 *   DB_URL_STAGING      — staging connection string
 *   DB_URL_PRODUCTION   — production connection string
 */
import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

function isCompliantSchema(dir: string): boolean {
  return existsSync(path.join(dir, 'schema.sql')) && existsSync(path.join(dir, 'migrations'));
}

function discoverSchemas(dbRoot: string): string[] {
  const entries = readdirSync(dbRoot, { withFileTypes: true });
  return entries
    .filter((e) => e.isDirectory() && isCompliantSchema(path.join(dbRoot, e.name)))
    .map((e) => e.name)
    .sort();
}

function resolveGoose(): string {
  try {
    execFileSync('goose', ['--version'], { stdio: 'ignore' });
    return 'goose';
  } catch {
    // not on PATH — fall through to the go run fallback
  }
  try {
    execFileSync('go', ['version'], { stdio: 'ignore' });
    return 'go run github.com/pressly/goose/v3/cmd/goose@v3.24.0';
  } catch {
    throw new Error(
      'goose is not installed and go is not available.\n' +
        'Install goose: https://pressly.github.io/goose/installation/\n' +
        '  or run:  go install github.com/pressly/goose/v3/cmd/goose@v3.24.0',
    );
  }
}

function resolveDbUrl(env: string): string {
  if (process.env['DB_URL']) return process.env['DB_URL'];

  if (env === 'local') {
    return 'postgres://app:dev_password@localhost:5432/app_dev?sslmode=disable';
  }
  if (env === 'staging') {
    const url = process.env['DB_URL_STAGING'];
    if (!url) throw new Error('DB_URL_STAGING is not set');
    return url;
  }
  if (env === 'production') {
    const url = process.env['DB_URL_PRODUCTION'];
    if (!url) throw new Error('DB_URL_PRODUCTION is not set');
    return url;
  }
  throw new Error(`Unknown environment: ${env}`);
}

function runGoose(goose: string, args: string[]): void {
  const [cmd, ...rest] = goose.split(' ');
  execFileSync(cmd!, [...rest, ...args], { stdio: 'inherit' });
}

async function main(): Promise<void> {
  const command = process.argv[2];
  const rest = process.argv.slice(3);

  if (!command) {
    console.error(
      'Usage: postgres-migrate [local|staging|production|status|new <schema> <description>]',
    );
    process.exit(1);
  }

  const dbRoot = process.cwd();

  if (command === 'new') {
    const [schema, ...descParts] = rest;
    if (!schema || descParts.length === 0) {
      console.error('Usage: postgres-migrate new <schema> <description>');
      process.exit(1);
    }
    const description = descParts.join('_');
    const goose = resolveGoose();
    const migrationsDir = path.join(dbRoot, schema, 'migrations');
    runGoose(goose, ['-dir', migrationsDir, 'create', `${schema}__${description}`, 'sql']);
    return;
  }

  const schemas = discoverSchemas(dbRoot);
  if (schemas.length === 0) {
    console.log('No compliant schema directories found.');
    return;
  }

  const goose = resolveGoose();

  if (command === 'status') {
    const dbUrl = resolveDbUrl('local');
    for (const schema of schemas) {
      console.log(`\n── Schema: ${schema} ──`);
      const migrationsDir = path.join(dbRoot, schema, 'migrations');
      runGoose(goose, [
        '-dir',
        migrationsDir,
        '-table',
        `${schema}.goose_version`,
        'postgres',
        dbUrl,
        'status',
      ]);
    }
    return;
  }

  const dbUrl = resolveDbUrl(command);
  for (const schema of schemas) {
    console.log(`\nApplying migrations for schema: ${schema}`);
    const migrationsDir = path.join(dbRoot, schema, 'migrations');
    runGoose(goose, [
      '-dir',
      migrationsDir,
      '-table',
      `${schema}.goose_version`,
      'postgres',
      dbUrl,
      'up',
    ]);
  }
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
