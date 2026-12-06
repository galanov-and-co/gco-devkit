import type { Component } from '../engine/template.js';
import type { DatabaseResource, DatabaseType } from './read.js';

/** The binding kinds a manifest accepts. Each has an entry in the binding-kind table (`src/scaffold/binding-kinds.ts`). */
export const BINDING_KIND_NAMES = ['d1', 'durable-object', 'worker'] as const;

/**
 * A worker's typed binding: `kind` names what `to` points at. A `d1` names a D1 database, a `durable-object` a host
 * and the class it holds (`class`), a `worker` an HTTP worker it calls through a service binding.
 */
export interface Binding {
  kind: (typeof BINDING_KIND_NAMES)[number];
  to: string;
  /** A `durable-object` binding's class, always named: nothing infers it. */
  class?: string;
}

/** `chat-room` → `CHAT_ROOM`; `ChatRoom` → `CHAT_ROOM`. */
function upperSnake(name: string): string {
  return name
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/-/g, '_')
    .toUpperCase();
}

/**
 * The env name a binding takes in the worker: `DB_<DATABASE>` for a D1, the class in upper snake case for a
 * Durable Object (`Tenant` → `TENANT`), and the called worker's name in upper snake case for a service (`api` → `API`).
 */
export function bindingEnvName(binding: Binding): string {
  if (binding.kind === 'd1') return `DB_${binding.to.toUpperCase()}`;
  if (binding.kind === 'durable-object') return upperSnake(binding.class ?? '');
  return upperSnake(binding.to);
}

/** The database names a component binds: a worker's `d1` bindings, any other component's `databases`. */
export function boundDatabaseNames(component: Component): string[] {
  if (component.type !== 'worker') {
    const listed: unknown = component.databases;
    return Array.isArray(listed) ? listed.filter((n): n is string => typeof n === 'string') : [];
  }
  return typedBindings(component)
    .filter((b) => b.kind === 'd1')
    .map((b) => b.to);
}

/** A worker's typed bindings, in `.gco.spec.json` order; none for any other component type. */
export function typedBindings(component: Component): Binding[] {
  if (component.type !== 'worker') return [];
  const bindings: unknown = component.bindings;
  return Array.isArray(bindings)
    ? (bindings as Binding[]).filter(
        (b) => (BINDING_KIND_NAMES as readonly unknown[]).includes(b?.kind) && typeof b.to === 'string',
      )
    : [];
}

/**
 * The component bound to the databases `names`, in the shape its type records them. A worker keeps its bindings of
 * every other kind, and each D1 binding still named, in place; a name it did not bind is appended.
 */
export function withBoundDatabases(component: Component, names: string[]): Component {
  if (component.type !== 'worker') return { ...component, databases: names };
  const kept = typedBindings(component).filter((b) => b.kind !== 'd1' || names.includes(b.to));
  const present = new Set(kept.filter((b) => b.kind === 'd1').map((b) => b.to));
  const added = names.filter((to) => !present.has(to)).map((to): Binding => ({ kind: 'd1', to }));
  return { ...component, bindings: [...kept, ...added] };
}

/** The worker with `binding` appended to its bindings. */
export function withBinding(component: Component, binding: Binding): Component {
  return { ...component, bindings: [...typedBindings(component), binding] };
}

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
  return boundDatabaseNames(component).map((name) => {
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
 * `databases` is the project's whole set, with any the command would add. `source` says which command would
 * scaffold them; a manifest that already holds them is `onePostgresMismatch`.
 */
export function assertOnePostgresDatabase(
  databases: Pick<DatabaseResource, 'type' | 'name'>[],
  source: 'create' | 'add',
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
  throw new Error(
    `--postgres names ${quotedList(postgres)}: ${why}. Pass one --postgres, and once the project exists give ` +
      `each further module a schema in "${first}" (${addSchema}). ${secondApp}`,
  );
}

/** A manifest that already holds a second Postgres database: every command refuses it until it is removed by hand. */
export function onePostgresMismatch(
  databases: Pick<DatabaseResource, 'type' | 'name'>[],
): { mismatch: string; fix: string } | null {
  const postgres = [...new Set(databases.filter((d) => d.type === 'postgres').map((d) => d.name))];
  if (postgres.length < 2) return null;
  const [first, ...rest] = postgres as [string, ...string[]];
  const addSchema = addSchemaCommand(first, databases);
  const dirs = rest.map((n) => `server/postgres/${n}/`);
  const workflows = rest.map((n) => `.github/workflows/postgres-${n}-ci.yml`);
  const one = rest.length === 1;
  const its = one ? 'its' : 'their';
  return {
    mismatch:
      `.gco.spec.json declares Postgres databases ${quotedList(postgres)}: a project has one Postgres database, ` +
      `as a hub tenant has one database.`,
    fix:
      `Remove ${quotedList(rest)} from "databases", and from every component's "databases", in .gco.spec.json: ` +
      `every command refuses this project until then. Then give each module of ${quotedList(rest)} a schema in ` +
      `"${first}" (${addSchema}) and move its migrations into "server/postgres/${first}/<schema>/migrations/", or ` +
      `move the component that needs it into a second app. Last, delete ${quotedList(dirs)} and every generated ` +
      `file that names ${one ? 'it' : 'them'}: ${its} compose services, ${quotedList(workflows)}, ${its} ` +
      `pnpm-workspace.yaml ${one ? 'entry' : 'entries'} and ${its} release-please ${one ? 'package' : 'packages'}.`,
  };
}
