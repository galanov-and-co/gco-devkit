import { readFile } from 'node:fs/promises';
import path from 'node:path';

export type DatabaseType = 'd1' | 'postgres';

export interface Component {
  name: string;
  type: 'website' | 'worker' | 'go' | 'mobile';
  path: string;
  /**
   * A Worker whose `wrangler.toml` is a template: the path pattern, relative to the project root
   * with `*` matching within one directory name, of the directories its rendered deployments are
   * written to (e.g. `deploy/*\/gateway`). Read as written; the `deploy` rule checks it.
   */
  deployments?: unknown;
}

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
