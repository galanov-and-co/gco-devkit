import { existsSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

/** What goose's `create … sql` writes into a new migration. */
export const MIGRATION_TEMPLATE = [
  '-- +goose Up',
  '-- +goose StatementBegin',
  "SELECT 'up SQL query';",
  '-- +goose StatementEnd',
  '',
  '-- +goose Down',
  '-- +goose StatementBegin',
  "SELECT 'down SQL query';",
  '-- +goose StatementEnd',
  '',
].join('\n');

/**
 * A schema name, as create-gco-app's `add schema` accepts one (`postgres-schemas.ts`), so a schema
 * argument can only name a directory inside the database package.
 */
export const SCHEMA_NAME = /^[a-z][a-z0-9_]*$/;

/** goose's timestamp version: the UTC time as YYYYMMDDHHMMSS. */
export function timestampVersion(now: Date): string {
  // `toISOString` writes ASCII digits and only these separators: `±YYYYYY-MM-DDTHH:mm:ss.sssZ`.
  return now.toISOString().replace(/[-+:.TZ]/g, '').slice(0, 14);
}

/**
 * The version a new migration takes: the UTC time, or one past the newest existing version when that is
 * not older, so a second migration in the same second still sorts after the first.
 */
export function nextVersion(existing: string[], now: Date): string {
  const versions = existing.flatMap((f) => /^(\d+)_.*\.sql$/.exec(f)?.[1] ?? []).map(BigInt);
  const stamp = BigInt(timestampVersion(now));
  const newest = versions.reduce((a, b) => (b > a ? b : a), 0n);
  return String(newest >= stamp ? newest + 1n : stamp);
}

/**
 * Create `<schema>/migrations/<version>_<schema>__<description>.sql` under the database package, the name
 * gco-doctor's db-structure rule requires, and return its path. The file is written here rather than by
 * `goose create`, which rewrites the name's `__` to `_`.
 */
export function newMigration(dbRoot: string, schema: string, descParts: string[], now = new Date()): string {
  if (!SCHEMA_NAME.test(schema)) {
    throw new Error(`new: schema "${schema}" is not a schema name: lowercase letters, digits and _, starting with a letter`);
  }
  const description = descParts.join('_');
  if (!/^[A-Za-z0-9_]+$/.test(description)) {
    throw new Error(`new ${schema}: the description "${descParts.join(' ')}" may hold only letters, digits and _`);
  }
  const migrationsDir = path.join(dbRoot, schema, 'migrations');
  if (!existsSync(migrationsDir)) {
    throw new Error(`new ${schema}: ${migrationsDir} does not exist. Add the schema first (create-gco-app add schema).`);
  }
  const file = path.join(migrationsDir, `${nextVersion(readdirSync(migrationsDir), now)}_${schema}__${description}.sql`);
  writeFileSync(file, MIGRATION_TEMPLATE, { flag: 'wx' });
  return file;
}
