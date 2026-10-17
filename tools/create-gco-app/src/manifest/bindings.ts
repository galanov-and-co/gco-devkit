import type { Component } from '../engine/template.js';
import type { DatabaseResource, DatabaseType } from './read.js';

/**
 * Map a component type to the DB type it can bind to.
 * Workers bind D1; go services bind postgres; frontends and mobile apps bind
 * nothing (mobile is a pure API consumer via the OpenAPI `calls:` graph).
 */
export function bindableDbType(componentType: Component['type']): DatabaseType | null {
  if (componentType === 'worker') return 'd1';
  if (componentType === 'go') return 'postgres';
  return null;
}

/**
 * The database a binding name names. A D1 and a Postgres database may share a name, so the lookup is by the type
 * the component binds as well as by name; a component that binds no type matches by name alone.
 */
export function findBoundDatabase(
  componentType: Component['type'],
  databases: DatabaseResource[],
  name: string,
): DatabaseResource | undefined {
  const dbType = bindableDbType(componentType);
  return databases.find((d) => d.name === name && (dbType === null || d.type === dbType));
}

/** `"a"`, `"a" and "b"`, `"a", "b" and "c"`. */
function quotedList(names: string[]): string {
  const quoted = names.map((n) => `"${n}"`);
  return quoted.length < 2 ? quoted.join('') : `${quoted.slice(0, -1).join(', ')} and ${quoted.at(-1)!}`;
}

/**
 * Refuse a Go service bound to more than one Postgres database. The service
 * opens one pool from one `PRIMARY_DB_URL`, and on the hub a tenant has one
 * database (RFC §8.1), so a second binding names a database it never reaches.
 * A new module takes a schema in the bound database instead.
 *
 * Only the names that are Postgres databases count: a name no Postgres database holds is refused elsewhere, as an
 * unknown or wrong-type binding. `source` says where the bindings came from: an `add` that would write them, or a
 * manifest that already holds them, which every command refuses until the extra names are removed by hand.
 */
export function assertOnePostgresBinding(
  component: Pick<Component, 'type' | 'name'>,
  names: string[],
  databases: DatabaseResource[],
  source: 'add' | 'manifest' = 'add',
): void {
  if (component.type !== 'go') return;
  const postgres = [...new Set(names)].filter((n) => databases.some((d) => d.type === 'postgres' && d.name === n));
  if (postgres.length < 2) return;
  const [first, ...rest] = postgres;
  const typeFlag = databases.some((d) => d.type !== 'postgres' && d.name === first) ? ' --type postgres' : '';
  const addSchema = `create-gco-app add schema ${first!} <schema>${typeFlag}`;
  const why =
    `Go service "${component.name}" can bind one Postgres database, and its bindings name ${quotedList(postgres)}: ` +
    `it opens one pool from PRIMARY_DB_URL, and a hub tenant has one database.`;
  throw new Error(
    source === 'add'
      ? `${why} Give a new module a schema in "${first!}" instead (${addSchema}), and don't bind ${quotedList(rest)}.`
      : `${why} Remove ${quotedList(rest)} from "${component.name}"'s "databases" in .gco.spec.json: every command ` +
          `refuses this project until then. Then give a new module a schema in "${first!}" (${addSchema}).`,
  );
}

/** Refuse a manifest whose bindings break a rule `add` holds: run on every read, before any command writes. */
export function assertManifestBindings(components: Component[], databases: DatabaseResource[]): void {
  for (const component of components) {
    assertOnePostgresBinding(component, component.databases ?? [], databases, 'manifest');
  }
}
