import { existsSync } from 'node:fs';
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { parse } from 'smol-toml';

import type { DatabaseResource, DatabaseType } from '../manifest.js';
import type { Rule, RuleResult } from '../types.js';

function isCompliantSchema(schemaDir: string, type: DatabaseType): boolean {
  if (type === 'd1') {
    return (
      existsSync(path.join(schemaDir, 'schema.ts')) &&
      existsSync(path.join(schemaDir, 'drizzle.config.ts')) &&
      existsSync(path.join(schemaDir, 'migrations'))
    );
  }
  return (
    existsSync(path.join(schemaDir, 'schema.sql')) &&
    existsSync(path.join(schemaDir, 'migrations'))
  );
}

async function readD1TopLevelBindings(wranglerPath: string): Promise<string[]> {
  if (!existsSync(wranglerPath)) return [];
  const content = await readFile(wranglerPath, 'utf-8');
  const config = parse(content) as Record<string, unknown>;
  const bindings = (config['d1_databases'] as { binding: string }[] | undefined) ?? [];
  return bindings.map((b) => b.binding);
}

/**
 * Postgres only: every `*.sql` file in a schema's `migrations/` must follow
 * `{numeric-id}_{schema}__{description}.sql` (the goose naming produced by
 * `postgres-migrate new`). D1 migration filenames are owned by drizzle-kit and
 * are not validated here.
 */
async function checkMigrationFilenames(
  schemaDir: string,
  schemaName: string,
  dbPath: string,
): Promise<RuleResult[]> {
  const results: RuleResult[] = [];
  const migrationsDir = path.join(schemaDir, 'migrations');
  let entries: string[];
  try {
    entries = await readdir(migrationsDir);
  } catch {
    return results;
  }
  const pattern = new RegExp(`^\\d+_${schemaName}__.+\\.sql$`);
  for (const entry of entries) {
    if (!entry.endsWith('.sql')) continue;
    if (!pattern.test(entry)) {
      results.push({
        resource: dbPath,
        file: `${dbPath}/${schemaName}/migrations/${entry}`,
        message: `Migration filename "${entry}" does not match {id}_${schemaName}__{description}.sql`,
        action: `Rename it, or create migrations via "postgres-migrate new ${schemaName} <description>"`,
      });
    }
  }
  return results;
}

async function checkDatabaseResource(
  projectRoot: string,
  db: DatabaseResource,
): Promise<RuleResult[]> {
  const results: RuleResult[] = [];
  const dbDir = path.join(projectRoot, db.path);
  const resource = db.path;

  if (!existsSync(dbDir)) {
    results.push({
      resource,
      file: db.path,
      message: 'Database directory is missing',
      action: `Run "add database ${db.type} ${db.name}" to recreate it`,
    });
    return results;
  }

  // Check each manifest-listed schema for compliance.
  const complianceMarkers =
    db.type === 'd1'
      ? 'schema.ts, drizzle.config.ts, migrations/'
      : 'schema.sql, migrations/';
  for (const schemaName of db.schemas) {
    const schemaDir = path.join(dbDir, schemaName);
    if (!existsSync(schemaDir)) {
      results.push({
        resource,
        file: `${db.path}/${schemaName}`,
        message: `Schema directory "${schemaName}" is missing`,
        action: `Run "add schema ${db.name} ${schemaName}" to recreate it`,
      });
    } else if (!isCompliantSchema(schemaDir, db.type)) {
      results.push({
        resource,
        file: `${db.path}/${schemaName}`,
        message: `Schema "${schemaName}" is missing compliance markers (${complianceMarkers})`,
        action: `Add the missing files or run "add schema ${db.name} ${schemaName}"`,
      });
    } else if (db.type === 'postgres') {
      results.push(...(await checkMigrationFilenames(schemaDir, schemaName, db.path)));
    }
  }

  // Discover compliant dirs not registered in the manifest.
  let entries: { name: string; isDirectory(): boolean }[] = [];
  try {
    entries = await readdir(dbDir, { withFileTypes: true });
  } catch {
    // directory unreadable — skip discovery
  }

  const registeredSchemas = new Set(db.schemas);
  for (const entry of entries) {
    if (!entry.isDirectory() || registeredSchemas.has(entry.name)) continue;
    if (isCompliantSchema(path.join(dbDir, entry.name), db.type)) {
      results.push({
        resource,
        file: `${db.path}/${entry.name}`,
        message: `Unregistered schema directory "${entry.name}" found on disk`,
        action: `Run "add schema ${db.name} ${entry.name}" to register it`,
      });
    }
  }

  // D1 only: validate wrangler.toml bindings.
  if (db.type === 'd1') {
    const wranglerPath = path.join(dbDir, 'wrangler.toml');
    const boundNames = await readD1TopLevelBindings(wranglerPath);
    const boundSet = new Set(boundNames);

    if (existsSync(wranglerPath)) {
      const lines = (await readFile(wranglerPath, 'utf-8')).split('\n');
      for (let i = 0; i < lines.length; i++) {
        if (lines[i]!.includes('placeholder-replace-with-')) {
          results.push({
            resource,
            file: 'wrangler.toml',
            line: i + 1,
            message: 'D1 database ID is a placeholder',
            action:
              'Create the D1 database with `wrangler d1 create <name> --location enam` and replace the placeholder ID',
          });
        }
      }
    }

    for (const schemaName of db.schemas) {
      const expected = `DB_${schemaName.toUpperCase()}`;
      if (!boundSet.has(expected)) {
        results.push({
          resource,
          file: 'wrangler.toml',
          message: `Schema "${schemaName}" has no D1 binding "${expected}"`,
          action: `Run "add schema ${db.name} ${schemaName}" to add the missing binding`,
        });
      }
    }

    for (const bindingName of boundNames) {
      if (!bindingName.startsWith('DB_')) continue;
      const schemaName = bindingName.slice(3).toLowerCase();
      if (!existsSync(path.join(dbDir, schemaName))) {
        results.push({
          resource,
          file: 'wrangler.toml',
          message: `Binding "${bindingName}" has no corresponding schema directory "${schemaName}"`,
          action: 'Remove the stale binding from wrangler.toml',
        });
      }
    }
  }

  return results;
}

export const dbStructureRule: Rule = {
  name: 'db-structure',
  async run(projectRoot, manifest) {
    const results: RuleResult[] = [];
    for (const db of manifest.spec.databases) {
      results.push(...(await checkDatabaseResource(projectRoot, db)));
    }
    return results;
  },
};
