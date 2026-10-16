#!/usr/bin/env node
/**
 * Postgres migration runner for a GCO database package (`server/postgres/<db>`).
 * Run with the working directory set to the package.
 *
 *   postgres-migrate up --schemas a,b      apply the named schemas' migrations, the URL read from
 *                                          /run/secrets/MIGRATION_DB_URL (the migration image's entrypoint)
 *   postgres-migrate local                 apply every schema's migrations to the local dev database
 *   postgres-migrate status                goose status of every schema on the local dev database
 *   postgres-migrate new <schema> <desc>   create a migration
 *   postgres-migrate generate [--check]    write each <schema>/schema.sql and tables.ts from the
 *                                          migrations; --check fails when either is stale
 *
 * `local` and `status` read DB_URL, falling back to the dev stack's default URL.
 */
import path from 'node:path';
import { generateFiles, staleFiles, writeFiles } from './generate.js';
import { gooseArgs, systemGoose } from './goose.js';
import { discoverSchemas, selectSchemas } from './schemas.js';
import { parseUpArgs, readMigrationUrl, up } from './up.js';

const USAGE =
  'Usage: postgres-migrate up --schemas <a,b> | local | status | new <schema> <description> | generate [--check]';

function localUrl(): string {
  return process.env['DB_URL'] ?? 'postgres://app:dev_password@localhost:5432/app_dev?sslmode=disable';
}

async function main(argv: string[]): Promise<void> {
  const [command, ...rest] = argv;
  const dbRoot = process.cwd();

  switch (command) {
    case 'up': {
      const schemas = selectSchemas(dbRoot, parseUpArgs(rest));
      up(dbRoot, schemas, readMigrationUrl(), systemGoose());
      return;
    }
    case 'local':
      up(dbRoot, discoverSchemas(dbRoot), localUrl(), systemGoose());
      return;
    case 'status': {
      const goose = systemGoose();
      for (const schema of discoverSchemas(dbRoot)) {
        console.log(`\n── Schema: ${schema} ──`);
        goose(gooseArgs(path.join(dbRoot, schema, 'migrations'), schema, 'status'), localUrl());
      }
      return;
    }
    case 'new': {
      const [schema, ...descParts] = rest;
      if (!schema || descParts.length === 0) throw new Error('Usage: postgres-migrate new <schema> <description>');
      const migrationsDir = path.join(dbRoot, schema, 'migrations');
      systemGoose()(['-dir', migrationsDir, 'create', `${schema}__${descParts.join('_')}`, 'sql']);
      return;
    }
    case 'generate': {
      const check = rest.includes('--check');
      const unknown = rest.filter((a) => a !== '--check');
      if (unknown.length > 0) throw new Error(`generate: unknown argument "${unknown[0]}". ${USAGE}`);
      const files = await generateFiles(dbRoot);
      if (!check) {
        writeFiles(dbRoot, files);
        for (const f of files) console.log(`wrote ${f.path}`);
        return;
      }
      const stale = staleFiles(dbRoot, files);
      if (stale.length > 0) {
        throw new Error(
          `Generated files are stale: ${stale.join(', ')}. They are generated from the migrations; ` +
            'run postgres-migrate generate and commit the result.',
        );
      }
      console.log(`${files.map((f) => f.path).join(', ') || 'no schema'}: up to date with the migrations`);
      return;
    }
    default:
      throw new Error(command ? `Unknown command "${command}". ${USAGE}` : USAGE);
  }
}

main(process.argv.slice(2)).catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
