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

/** goose's timestamp version: the UTC time as YYYYMMDDHHMMSS. */
export function timestampVersion(now: Date): string {
  return now.toISOString().replace(/\D/g, '').slice(0, 14);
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
