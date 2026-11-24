import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { Eta } from 'eta';
import { getDependencySources } from '../dependencies/sources.js';
import type { TemplateDependencies } from '../dependencies/sources.js';
import type { Binding } from '../manifest/bindings.js';
import type { DatabaseResource } from '../manifest/read.js';
import { bindingFragmentPath, isKnownSlot } from '../scaffold/binding-kinds.js';
import { goRoutePrefix } from './go-route-prefix.js';
import { postgresDev } from './postgres-dev.js';
import { workerPrefix } from './worker-names.js';

/** A single project component (website, worker, go). */
export interface Component {
  /** Short identifier, e.g. "api", "main", "notifications" */
  name: string;
  /** Component type */
  type: 'website' | 'worker' | 'go' | 'mobile';
  /** Workspace-relative path, e.g. "edge/workers/api" */
  path: string;
  /** A go service's Postgres database names. A worker with this key is refused; empty/missing means unbound. */
  databases?: string[];
  /** A worker's typed bindings. Empty/missing means unbound. */
  bindings?: Binding[];
}

/** Context passed to every template render. */
export interface TemplateContext {
  projectName: string;
  org: string;
  orgRepo: string;
  domain: string;
  componentName?: string;
  componentPath?: string;
  workflowFileName?: string;
  /**
   * `release.yml` rendering: the marks that open and close its generated part
   * (`src/generated/marks.ts`). The template holds only their slots.
   */
  releaseMarks?: { begin: string; end: string };
  /**
   * The project's component graph as of THIS render.
   *
   * REQUIRED: templates branch on it — the Astro
   * `base` and `outDir` follow `components.filter(type === 'website').length`
   * — and Eta stringifies a missing leaf as `undefined` rather than throwing, so
   * an omitted graph silently selects the multi-website branch. A project with
   * no components yet passes `[]`, which is a different statement from "not
   * supplied"; `tsc` is what keeps the two apart.
   */
  components: Component[];
  databases?: DatabaseResource[];
  /**
   * Component-scoped rendering: resolved DatabaseResource entries bound to
   * the component being rendered. Workers see their bound D1s; go services
   * see their bound postgres DBs. Undefined outside component rendering.
   */
  componentDatabases?: DatabaseResource[];
  /** Binding-fragment rendering (`it.slot`): the bound database the fragment renders for. */
  binding?: DatabaseResource;
  /** DB-scoped rendering: the database name (e.g. "main") */
  dbName?: string;
  /** DB-scoped rendering: workspace-relative path to the DB directory */
  dbPath?: string;
  /** Schema-scoped rendering: the schema name (e.g. "public", "users") */
  schemaName?: string;
  dependencies?: TemplateDependencies;
  hasComponentType?: Partial<{
    website: boolean;
    worker: boolean;
    go: boolean;
  }>;
  /**
   * Root-scope rendering: whether the static `packages/openapi` workspace
   * package is emitted (true when an OpenAPI consumer — worker or go — exists).
   */
  hasOpenapiPackage?: boolean;
  /**
   * Root-scope rendering (F15): worker/go components left unbound by an
   * ambiguous DB spec — there are ≥2 DBs of the type they would bind, so no
   * binding was auto-picked. Drives the README's "Unbound components"
   * section. Empty / undefined when every worker/go is bound or stateless.
   */
  unboundComponents?: UnboundComponentNotice[];
}

/**
 * F15: a worker/go component left unbound by an ambiguous DB spec, as
 * surfaced to the README template.
 */
export interface UnboundComponentNotice {
  /** Component type — `worker` or `go`. */
  type: string;
  /** Component name. */
  name: string;
  /** The DB type it would bind (`d1` or `postgres`). */
  dbType: string;
  /** Names of the candidate DBs the user must choose between. */
  candidateDbNames: string[];
}

export type RootContext = Omit<TemplateContext, 'componentName' | 'componentPath'> & {
  type: 'root';
};
export type ComponentContext = TemplateContext & {
  type: 'component';
  componentName: string;
  componentPath: string;
};
export type RenderContext = RootContext | ComponentContext;

/**
 * Eta instance configured with `<%` / `%>` delimiters and `it.` variable prefix.
 * Using these delimiters avoids conflicts with `{{ }}` syntax used in config files.
 *
 * `autoTrim: false` preserves newlines after `<%= %>` interpolation tags, which is
 * required for YAML files where each value must be on its own line.
 * Code-only `<% %>` blocks use `-%>` explicitly when they need to eat their trailing
 * newline (e.g. loop openers/closers in YAML templates).
 */
const eta = new Eta({
  tags: ['<%', '%>'],
  varName: 'it',
  autoEscape: false,
  autoTrim: false,
});

/**
 * Render a template file against the given context.
 *
 * - Files with a `.eta` extension are rendered with Eta.
 * - All other files are returned verbatim (no interpolation).
 *
 * NARROWING `dependencies` IS ALL-OR-NOTHING, AND GETTING IT WRONG IS SILENT.
 * `context.dependencies` is filled from `getDependencySources()` when the caller
 * leaves it undefined, and that fallback hands the template the FULL source set.
 * There is no partial narrowing: a caller that wants the template to see less
 * than everything must resolve the sources itself and pass a complete, modified
 * object. Passing a narrowed field any other way — a conditional spread that
 * collapses because `context.dependencies` was undefined, for instance — leaves
 * the fallback to re-inject the unnarrowed set, the render succeeds, and the
 * output looks exactly like a caller that never tried.
 *
 * `writeInitialConfigs` in `create.ts` is the live example: it narrows
 * `dependencies.catalogs` so a non-mobile project carries no Expo catalog, and it
 * resolves the sources explicitly for precisely this reason. That narrowing is
 * load-bearing — `gco-doctor`'s `expo-notifier` rule errors on a workspace whose
 * catalog and notifier caller disagree — and it is pinned behind the scaffold
 * matrix in `create.integration.test.ts`, which goes red if this fallback ever
 * wins again.
 */
export async function renderTemplate(
  templatePath: string,
  context: TemplateContext,
): Promise<string> {
  const source = await readFile(templatePath, 'utf-8');

  if (path.extname(templatePath) === '.eta') {
    const dependencies = context.dependencies ?? (await getDependencySources());
    const slot = await slotsFor(source, { ...context, dependencies });
    const rendered = eta.renderString(source, {
      ...context,
      dependencies,
      // A component's per-binding parts, from the binding-kind table (`slotsFor`).
      slot,
      // The project part of every Cloudflare Worker name (`./worker-names.ts`).
      workerPrefix: workerPrefix(context.projectName),
      // The dev stack's Postgres values, one source with compose.yaml (`./postgres-dev.ts`).
      postgresDev,
      // Where a Go component serves its API routes (`./go-route-prefix.ts`).
      goRoutePrefix,
    });
    return rendered;
  }

  return source;
}

/** How `it.slot` lays out its fragments: `indent` prefixes each non-empty line; `separator` joins them inline. */
export interface SlotOptions {
  indent?: string;
  separator?: string;
}

type Slot = (name: string, options?: SlotOptions) => string;

const SLOT_CALL = /it\.slot\(\s*'([^']+)'/g;

/** The binding kind a component's bound database renders as. */
function bindingKindOf(db: DatabaseResource): Binding['kind'] {
  if (db.type === 'd1') return 'd1';
  throw new Error(`Bound database "${db.name}" of type "${db.type}" has no binding kind: no template may call it.slot for it.`);
}

/**
 * `it.slot(name, options)` for a template's source: the fragment the binding-kind table names for `name`, rendered
 * once per binding in `context.componentDatabases`, in manifest order, with that binding as `it.binding`. Eta
 * renders synchronously, so every slot the source names is rendered here first. A slot name no binding kind fills
 * throws, bindings or none, so a misspelt slot never renders as an empty part.
 */
async function slotsFor(source: string, context: TemplateContext): Promise<Slot> {
  const rendered = new Map<string, string[]>();
  for (const [, name] of source.matchAll(SLOT_CALL)) {
    if (rendered.has(name!)) continue;
    if (!isKnownSlot(name!)) throw new Error(`no binding kind fills slot "${name}".`);
    const parts: string[] = [];
    for (const db of context.componentDatabases ?? []) {
      parts.push(await renderTemplate(bindingFragmentPath(bindingKindOf(db), name!), { ...context, binding: db }));
    }
    rendered.set(name!, parts);
  }
  return (name, options = {}) => {
    const parts = rendered.get(name);
    if (parts === undefined) throw new Error(`it.slot("${name}") must name its slot as a single-quoted literal.`);
    if (options.separator !== undefined) return parts.map((part) => part.replace(/\n$/, '')).join(options.separator);
    const indent = options.indent ?? '';
    return parts.map((part) => (indent ? part.replace(/^(?=.)/gm, indent) : part)).join('');
  };
}
