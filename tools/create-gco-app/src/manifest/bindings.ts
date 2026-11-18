import type { Component } from '../engine/template.js';
import type { DatabaseResource, DatabaseType } from './read.js';

/**
 * Map a component type to the DB type it can bind to.
 * Workers bind D1; go services bind postgres; websites and mobile apps bind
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

/**
 * The databases a component's binding names resolve to, in order. Every name resolves: `readManifest` refuses a
 * manifest binding that names no database of the component's type, and `add go --databases` and `add binding`
 * check the names they write. A name that does not is thrown on, never dropped, so a missed check cannot render
 * the component unbound.
 */
export function resolveBoundDatabases(component: Component, databases: DatabaseResource[]): DatabaseResource[] {
  return (component.databases ?? []).map((name) => {
    const db = bindableDbType(component.type) === null ? undefined : findBoundDatabase(component.type, databases, name);
    if (db) return db;
    throw new Error(
      `Component "${component.type}/${component.name}" binds "${name}", which resolves to no database it can bind. ` +
        'readManifest and add refuse such a binding before this point: this is a create-gco-app bug.',
    );
  });
}

/** `"a"`, `"a" and "b"`, `"a", "b" and "c"`. */
export function quotedList(names: string[]): string {
  const quoted = names.map((n) => `"${n}"`);
  return quoted.length < 2 ? quoted.join('') : `${quoted.slice(0, -1).join(', ')} and ${quoted.at(-1)!}`;
}

/** The `add schema` command for a schema in Postgres database `name`, with `--type` when a D1 shares the name. */
function addSchemaCommand(name: string, databases: Pick<DatabaseResource, 'type' | 'name'>[]): string {
  const typeFlag = databases.some((d) => d.type !== 'postgres' && d.name === name) ? ' --type postgres' : '';
  return `create-gco-app add schema ${name} <schema>${typeFlag}`;
}

/**
 * Refuse a project with more than one Postgres database. A hub tenant has one database (RFC §8.1), each Go
 * service opens one pool from one `PRIMARY_DB_URL`, and each database package builds its own migration image, so
 * a second database has nowhere to deploy. A new module takes a schema in the one database; a component that
 * needs a Postgres database of its own belongs in a second app. D1 databases are not counted.
 *
 * `databases` is the project's whole set, with any the command would add. `source` says where they came from: a
 * `create` or an `add` that would scaffold them, or a manifest that already holds them, which every command
 * refuses until the extra databases are removed by hand.
 */
export function assertOnePostgresDatabase(
  databases: Pick<DatabaseResource, 'type' | 'name'>[],
  source: 'create' | 'add' | 'manifest',
): void {
  const postgres = [...new Set(databases.filter((d) => d.type === 'postgres').map((d) => d.name))];
  if (postgres.length < 2) return;
  const [first, ...rest] = postgres as [string, ...string[]];
  const addSchema = addSchemaCommand(first, databases);
  const secondApp = 'A component that needs a Postgres database of its own belongs in a second app.';
  const why = 'a project has one Postgres database, as a hub tenant has one database';
  if (source === 'add') {
    throw new Error(
      `This project has Postgres database "${first}", and ${quotedList(rest)} would be a second: ${why}. ` +
        `Give a new module a schema in "${first}" instead (${addSchema}). ${secondApp}`,
    );
  }
  if (source === 'create') {
    throw new Error(
      `--postgres names ${quotedList(postgres)}: ${why}. Pass one --postgres, and once the project exists give ` +
        `each further module a schema in "${first}" (${addSchema}). ${secondApp}`,
    );
  }
  const dirs = rest.map((n) => `server/postgres/${n}/`);
  const workflows = rest.map((n) => `.github/workflows/postgres-${n}-ci.yml`);
  const one = rest.length === 1;
  const its = one ? 'its' : 'their';
  throw new Error(
    `.gco.spec.json declares Postgres databases ${quotedList(postgres)}: ${why}. Remove ${quotedList(rest)} from ` +
      `"databases", and from every component's "databases", in .gco.spec.json: every command refuses this ` +
      `project until then. Then give each module of ${quotedList(rest)} a schema in "${first}" (${addSchema}) and ` +
      `move its migrations into "server/postgres/${first}/<schema>/migrations/", or move the component that needs ` +
      `it into a second app. Last, delete ${quotedList(dirs)} and every generated file that names ` +
      `${one ? 'it' : 'them'}: ${its} compose services, ${quotedList(workflows)}, ${its} pnpm-workspace.yaml ` +
      `${one ? 'entry' : 'entries'} and ${its} release-please ${one ? 'package' : 'packages'}.`,
  );
}

/**
 * Refuse a manifest binding that names no database of the type the component binds: a go service's name must be a
 * Postgres database, a worker's a D1, and a website or mobile app binds none. `add` never writes one, so the
 * manifest was edited by hand.
 */
function assertBindingsResolve(component: Component, databases: DatabaseResource[]): void {
  const dbType = bindableDbType(component.type);
  for (const name of new Set(component.databases ?? [])) {
    if (dbType !== null && findBoundDatabase(component.type, databases, name)) continue;
    const others = databases.filter((d) => d.name === name).map((d) => d.type);
    const is = others.length === 0 ? '' : ` ("${name}" is ${others.map((t) => `a ${t}`).join(' and ')} database)`;
    const what =
      dbType === null ? `a ${component.type} binds no database` : `the manifest has no ${dbType} database "${name}"`;
    throw new Error(
      `Component "${component.type}/${component.name}" binds "${name}", and ${what}${is}. ` +
        `Remove "${name}" from "${component.name}"'s "databases" in .gco.spec.json: every command refuses this ` +
        `project until then.`,
    );
  }
}

/**
 * Refuse a manifest that breaks a rule `create` and `add` hold: run on every read, before any command writes. The
 * project's one Postgres database is checked first, since its recovery also edits the components' bindings.
 */
export function assertManifestDatabases(components: Component[], databases: DatabaseResource[]): void {
  assertOnePostgresDatabase(databases, 'manifest');
  for (const component of components) assertBindingsResolve(component, databases);
}
