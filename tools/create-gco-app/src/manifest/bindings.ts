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
 * Every name a go service binds is a Postgres binding, whatever else shares the name.
 */
export function assertOnePostgresBinding(component: Pick<Component, 'type' | 'name'>, names: string[]): void {
  if (component.type !== 'go') return;
  const distinct = [...new Set(names)];
  if (distinct.length < 2) return;
  const [first, ...rest] = distinct;
  throw new Error(
    `Go service "${component.name}" can bind one Postgres database, and its bindings name ${quotedList(distinct)}: ` +
      `it opens one pool from PRIMARY_DB_URL, and a hub tenant has one database. ` +
      `Give a new module a schema in "${first!}" instead (create-gco-app add schema ${first!} <schema>), ` +
      `and don't bind ${quotedList(rest)}.`,
  );
}

/** Refuse a manifest whose bindings break a rule `add` holds: run on every read, before any command writes. */
export function assertManifestBindings(components: Component[]): void {
  for (const component of components) assertOnePostgresBinding(component, component.databases ?? []);
}
