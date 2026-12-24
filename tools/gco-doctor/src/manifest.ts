import { readFile } from 'node:fs/promises';
import path from 'node:path';

export type DatabaseType = 'd1' | 'postgres';

/** A worker's typed binding: `kind` names what `to` points at. */
export interface Binding {
  kind: string;
  to: string;
  /** A `durable-object` binding's class, on the host `to` names. */
  class?: string;
}

export interface Component {
  name: string;
  type: 'website' | 'worker' | 'go' | 'mobile';
  path: string;
  /** A go service's Postgres database names. A worker with this key is refused. */
  databases?: string[];
  /** A worker's typed bindings. */
  bindings?: Binding[];
  /** A worker's role: `durable-object` for a host of Durable Object classes, else an HTTP worker. */
  role?: string;
  /** The area a backend serves its API at, `/api/<area>`. As written; the `api-areas` rule checks it. */
  area?: unknown;
  /** `true` on a backend with no public address. As written. */
  internal?: unknown;
  /** A host's Durable Object class names. */
  classes?: string[];
  /** As written. A worker carries i18n only with `true`; see `carriesI18n`. */
  i18n?: unknown;
  /**
   * A Worker whose `wrangler.toml` is a template: the path pattern, relative to the project root
   * with `*` matching within one directory name, of the directories its rendered deployments are
   * written to (e.g. `deploy/*\/gateway`). Read as written; the `deploy` rule checks it.
   */
  deployments?: unknown;
}

/**
 * Whether the i18n checks apply to `component`. A worker opts in to i18n with `"i18n": true` and carries no catalog
 * without it, as gco-i18n skips it; every other component type takes i18n by its type.
 */
export const carriesI18n = (component: Component): boolean => component.type !== 'worker' || component.i18n === true;

export interface DatabaseResource {
  type: DatabaseType;
  name: string;
  path: string;
  schemas: string[];
}

export interface GcoSpec {
  org: string;
  domain: string;
  /** The `i18n` block as written, or undefined when there is none; the `i18n` rule checks it. */
  i18n: unknown;
  components: Component[];
  databases: DatabaseResource[];
}

export interface ProjectManifest {
  name: string;
  spec: GcoSpec;
}

/** `"a"`, `"a" and "b"`, `"a", "b" and "c"`. */
function quotedList(names: readonly string[]): string {
  const quoted = names.map((n) => `"${n}"`);
  return quoted.length < 2 ? quoted.join('') : `${quoted.slice(0, -1).join(', ')} and ${quoted.at(-1)!}`;
}

/**
 * Refuse a component of the retired `frontend` type. It is the `website` type under its old name, and is never read
 * as one: the manifest says what it holds. Only the type changes; a recorded `path` keeps its directory.
 */
function refuseFrontendComponents(components: readonly { name: string; type: string }[]): void {
  const names = components.filter((c) => c.type === 'frontend').map((c) => c.name);
  if (names.length === 0) return;
  const several = names.length > 1;
  throw new Error(
    `.gco.spec.json lists ${several ? 'components' : 'component'} ${quotedList(names)} as "type": "frontend", ` +
      `a type gco-doctor no longer reads. In .gco.spec.json, write "type": "website" for ` +
      `${quotedList(names)}; ${several ? 'their' : 'its'} "path" stays as it is.`,
  );
}

/**
 * Refuse a worker that binds through `databases`, printing the `bindings` that replace it.
 * The printed bindings keep only the manifest's d1 databases, then the worker's own Durable Object and service
 * bindings as written, so create-gco-app accepts them and following the fix drops none.
 */
function refuseWorkerDatabases(components: readonly Component[], databases: unknown): void {
  const d1Names = new Set(
    (Array.isArray(databases) ? (databases as DatabaseResource[]) : [])
      .filter((d) => d?.type === 'd1')
      .map((d) => d.name),
  );
  const lines = components
    .filter((c) => c.type === 'worker' && c.databases !== undefined)
    .map((c) => {
      const declared: unknown = c.bindings;
      const bound = Array.isArray(declared)
        ? (declared as Binding[]).filter((b) => b?.kind === 'd1').map((b) => b.to)
        : [];
      const listed: unknown[] = Array.isArray(c.databases) ? c.databases : [c.databases];
      const names = [...new Set([...bound, ...listed].filter((n) => typeof n === 'string'))];
      const kept = names.filter((n) => d1Names.has(n));
      const missing = names.filter((n) => !d1Names.has(n));
      const others = Array.isArray(declared)
        ? (declared as Binding[]).filter((b) => b?.kind === 'durable-object' || b?.kind === 'worker')
        : [];
      const bindings = JSON.stringify([...kept.map((to) => ({ kind: 'd1', to })), ...others]);
      const leftOut =
        missing.length > 0
          ? ` Leave out ${quotedList(missing)}: the manifest has no d1 database of ` +
            `${missing.length > 1 ? 'those names' : 'that name'}.`
          : '';
      return (
        `Worker "${c.name}" in .gco.spec.json binds through "databases", which gco-doctor no longer reads. ` +
        `Replace its "databases" with "bindings": ${bindings}.${leftOut}`
      );
    });
  if (lines.length > 0) throw new Error(lines.join('\n'));
}

/**
 * Read a GCO project manifest from `<projectRoot>/.gco.spec.json` — the single
 * source of truth for project identity and scaffold state.
 *
 * `name` is the authoritative project identity (emitted by `create-gco-app`).
 * A missing/empty `name` is a hard error: it signals a spec that predates the
 * identity model or was hand-edited, which downstream rules cannot trust.
 */
export async function readManifest(projectRoot: string): Promise<ProjectManifest> {
  const specPath = path.join(projectRoot, '.gco.spec.json');

  let specRaw: string;
  try {
    specRaw = await readFile(specPath, 'utf-8');
  } catch {
    throw new Error(`No .gco.spec.json found at ${specPath} — is this a GCO project?`);
  }
  const spec = JSON.parse(specRaw) as Record<string, unknown>;

  const name = spec['name'];
  if (typeof name !== 'string' || name.length === 0) {
    throw new Error(
      `"name" is required in ${specPath}. Add the project identity field ` +
        `(e.g. the project directory name) and re-run.`,
    );
  }

  const components = (spec['components'] as Component[] | undefined) ?? [];
  refuseFrontendComponents(components);
  refuseWorkerDatabases(components, spec['databases']);

  return {
    name,
    spec: {
      org: typeof spec['org'] === 'string' ? spec['org'] : '',
      domain: typeof spec['domain'] === 'string' ? spec['domain'] : '',
      i18n: spec['i18n'],
      components,
      databases: (spec['databases'] as DatabaseResource[] | undefined) ?? [],
    },
  };
}
