import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

/** A schema directory is one that holds both `schema.sql` and `migrations/`. */
export function isCompliantSchema(dir: string): boolean {
  return existsSync(path.join(dir, 'schema.sql')) && existsSync(path.join(dir, 'migrations'));
}

/** Every schema directory of the database package at `dbRoot`, sorted by name. */
export function discoverSchemas(dbRoot: string): string[] {
  return readdirSync(dbRoot, { withFileTypes: true })
    .filter((e) => e.isDirectory() && isCompliantSchema(path.join(dbRoot, e.name)))
    .map((e) => e.name)
    .sort();
}

/**
 * The schemas named by `--schemas a,b`, as listed; `up` and `status` apply them in
 * name order whatever the list's order. Each must be a schema directory of the
 * package; an unknown or repeated name is refused by name, so a deployer passing
 * the wrong list stops before goose touches the database.
 */
export function selectSchemas(dbRoot: string, list: string): string[] {
  const names = list.split(',').map((s) => s.trim());
  if (names.some((n) => n === '')) {
    throw new Error(`--schemas takes a comma-separated list of schema names, got "${list}"`);
  }
  const known = new Set(discoverSchemas(dbRoot));
  const seen = new Set<string>();
  for (const name of names) {
    if (seen.has(name)) throw new Error(`--schemas names "${name}" twice`);
    seen.add(name);
    if (!known.has(name)) {
      const have = [...known].join(', ') || 'none';
      throw new Error(
        `--schemas names "${name}", which is not a schema directory (schema.sql and migrations/) ` +
          `of this database package; it has: ${have}`,
      );
    }
  }
  return names;
}

export interface Migration {
  readonly schema: string;
  readonly file: string;
  /** goose's version: the file name's leading digits. */
  readonly version: bigint;
}

/** A schema's goose migrations, in goose's order (by version). */
export function schemaMigrations(dbRoot: string, schema: string): Migration[] {
  const dir = path.join(dbRoot, schema, 'migrations');
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith('.sql'))
    .map((f) => {
      const match = /^(\d+)_/.exec(f);
      if (!match) {
        throw new Error(`${schema}/migrations/${f}: a goose migration's name starts with its version, <digits>_`);
      }
      return { schema, file: path.join(dir, f), version: BigInt(match[1]!) };
    })
    .sort((a, b) => (a.version < b.version ? -1 : a.version > b.version ? 1 : 0));
}

/**
 * The SQL goose runs for a migration's Up: the lines after `-- +goose Up` and
 * before `-- +goose Down`. goose's other annotations are SQL comments, which
 * Postgres ignores.
 */
export function upSection(file: string): string {
  const lines = readFileSync(file, 'utf-8').split('\n');
  const isAnnotation = (line: string, word: string): boolean =>
    new RegExp(`^--\\s*\\+goose\\s+${word}\\b`, 'i').test(line.trim());
  const start = lines.findIndex((l) => isAnnotation(l, 'Up'));
  if (start === -1) throw new Error(`${file}: no "-- +goose Up" annotation`);
  const end = lines.findIndex((l, i) => i > start && isAnnotation(l, 'Down'));
  return lines.slice(start + 1, end === -1 ? undefined : end).join('\n');
}
