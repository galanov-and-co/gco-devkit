import { readFileSync } from 'node:fs';
import path from 'node:path';

import { gooseArgs, type GooseRunner } from './goose.js';
import { schemaMigrations } from './schemas.js';

/** Where a container's secret files are mounted (RFC §6.3). */
export const SECRETS_DIR = '/run/secrets';
export const MIGRATION_DB_URL = 'MIGRATION_DB_URL';

/**
 * The migration role's URL, from its secret file. A missing or empty file is
 * refused by its path: the job never falls back to another URL.
 */
export function readMigrationUrl(secretsDir: string = SECRETS_DIR): string {
  const file = path.join(secretsDir, MIGRATION_DB_URL);
  let url: string;
  try {
    url = readFileSync(file, 'utf-8').trim();
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code ?? 'unreadable';
    throw new Error(`${file} could not be read (${code}): mount the migration role's URL there`);
  }
  if (url === '') throw new Error(`${file} is empty: it must hold the migration role's URL`);
  return url;
}

/** Runs `run` for one schema, a failure named by its schema. */
function forSchema(schema: string, run: () => void): void {
  try {
    run();
  } catch (err) {
    throw new Error(`Schema ${schema}: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/**
 * Apply each given schema's migrations with goose, schema by schema in name order
 * whatever order they are given in (generate, the Go Makefile and testutil apply
 * them in the same order), each schema's version table inside it
 * (`<schema>.goose_version`). The schemas must exist: a migration never creates
 * one, the platform does. A schema with no migration yet is skipped, since goose
 * refuses an empty directory.
 */
export function up(dbRoot: string, schemas: string[], dbUrl: string, goose: GooseRunner): void {
  for (const schema of [...schemas].sort()) {
    if (schemaMigrations(dbRoot, schema).length === 0) {
      console.log(`Schema ${schema}: no migrations yet; skipped.`);
      continue;
    }
    console.log(`Applying migrations for schema: ${schema}`);
    forSchema(schema, () =>
      goose(gooseArgs(path.join(dbRoot, schema, 'migrations'), schema, 'up'), dbUrl),
    );
  }
}

/** goose status of each given schema, in name order, a failure named by its schema. */
export function status(dbRoot: string, schemas: string[], dbUrl: string, goose: GooseRunner): void {
  for (const schema of [...schemas].sort()) {
    console.log(`\n── Schema: ${schema} ──`);
    forSchema(schema, () =>
      goose(gooseArgs(path.join(dbRoot, schema, 'migrations'), schema, 'status'), dbUrl),
    );
  }
}

/** `--schemas a,b` or `--schemas=a,b`; anything else is refused. */
export function parseUpArgs(args: string[]): string {
  let list: string | undefined;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === '--schemas') {
      list = args[++i];
      if (list === undefined) throw new Error('--schemas needs a value: --schemas a,b');
    } else if (arg.startsWith('--schemas=')) {
      list = arg.slice('--schemas='.length);
    } else {
      throw new Error(`up: unknown argument "${arg}": up takes --schemas a,b`);
    }
  }
  if (list === undefined) throw new Error('up needs --schemas a,b: the schemas this job migrates');
  return list;
}
