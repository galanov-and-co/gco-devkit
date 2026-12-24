import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { Eta } from 'eta';
import { getDependencySources } from '../dependencies/sources.js';
import type { TemplateDependencies } from '../dependencies/sources.js';
import type { Binding } from '../manifest/bindings.js';
import type { DatabaseResource } from '../manifest/read.js';
import { tokenSecrets, type TokenSecretSpec } from '../manifest/token-secret.js';
import { BINDINGS_BEGIN_MARK, BINDINGS_END_MARK, GENERATED_TS_MARK } from '../generated/marks.js';
import { bindingFragmentPath, bindingTarget, isKnownSlot, kindFillsSlot, type BindingTargetValue } from '../scaffold/binding-kinds.js';
import { classModuleStem } from '../manifest/classes.js';
import { LANGUAGE_UI_PARAGRAPHS } from '../scaffold/project-files/readme-languages.js';
import { apiOwners, apiPrefix, backendSpec, isBackend, publicBackends, type BackendSpec } from './api-prefix.js';
import { postgresDev } from './postgres-dev.js';
import { siteHosts, websiteHost } from './website-host.js';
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
  /** A worker that takes the i18n part (`.gco.spec.json` `"i18n": true`). Missing means none. */
  i18n?: true;
  /** A worker's role; missing means `http`. Only a worker records one. */
  role?: WorkerRole;
  /** A host's Durable Object class names, in `.gco.spec.json` order. Only a host records them. */
  classes?: string[];
  /**
   * A backend's API area, `user` or nested `user/session`: it serves at `/api/<area>` (`./api-prefix.ts`). Only an
   * HTTP Worker or a Go service records one.
   */
  area?: string;
  /** A backend with no public address, which only the product's own components reach. It records no `area`. */
  internal?: true;
  /**
   * A website's own production host, at whose root it serves (`./website-host.ts`). Missing means the project's
   * `domain`. Only a website records one.
   */
  domain?: string;
}

/** What a worker is: an HTTP worker serves requests, a host holds Durable Object classes. */
export const WORKER_ROLES = ['http', 'durable-object'] as const;
export type WorkerRole = (typeof WORKER_ROLES)[number];

/** A worker's role, `http` unless the manifest writes one. */
export function workerRole(component: Pick<Component, 'role'>): WorkerRole {
  return component.role ?? 'http';
}

/** The render-context fields of a worker's role: its role and, for a host, its classes; none for another type. */
export function roleContext(component: Pick<Component, 'type' | 'role' | 'classes'>): Pick<TemplateContext, 'role' | 'classes'> {
  if (component.type !== 'worker') return {};
  return { role: workerRole(component), classes: [...(component.classes ?? [])] };
}

/**
 * The context's `hasComponentType` for `components`: whether each type is present, `worker` counting HTTP workers
 * only. It is the one HTTP-worker test of every OpenAPI site: `packages/openapi`, its CI and hook, the root OpenAPI
 * scripts and the clients a caller generates are for a component that serves an HTTP API, which a host does not.
 */
export function componentTypesPresent(
  components: readonly Pick<Component, 'type' | 'role'>[],
): { website: boolean; worker: boolean; go: boolean } {
  return {
    website: components.some((c) => c.type === 'website'),
    worker: components.some(isHttpWorker),
    go: components.some((c) => c.type === 'go'),
  };
}

/**
 * A worker that serves HTTP: one of role `http`. The test every OpenAPI site makes of a worker, templates included
 * (`it.isHttpWorker`): an HTTP worker owns or shares the edge OpenAPI surface, a host has none.
 */
export function isHttpWorker(component: Pick<Component, 'type' | 'role'>): boolean {
  return component.type === 'worker' && !isHost(component);
}

/** A worker of role `durable-object`: it holds classes and serves no HTTP. */
export function isHost(component: Pick<Component, 'type' | 'role'>): boolean {
  return component.type === 'worker' && workerRole(component) === 'durable-object';
}

/** Context passed to every template render. */
export interface TemplateContext {
  projectName: string;
  org: string;
  orgRepo: string;
  domain: string;
  /**
   * The project's own Cloudflare token secret, by name, or one for each environment (`.gco.spec.json`). Undefined
   * takes the workflows' default. A template reads `it.tokenSecrets`.
   */
  cloudflareTokenSecret?: TokenSecretSpec | undefined;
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
   * `base` and `outDir` follow the websites that share the project's domain (`it.websiteHost`)
   * — and Eta stringifies a missing leaf as `undefined` rather than throwing, so
   * an omitted graph silently selects the multi-website branch. A project with
   * no components yet passes `[]`, which is a different statement from "not
   * supplied"; `tsc` is what keeps the two apart.
   */
  components: Component[];
  databases?: DatabaseResource[];
  /**
   * Component-scoped rendering: resolved DatabaseResource entries bound to
   * the component being rendered. Go services see their bound postgres DBs;
   * a worker's CI workflow sees its bound D1s, and its slots read `bindings`.
   * Undefined outside component rendering.
   */
  componentDatabases?: DatabaseResource[];
  /**
   * Component-scoped rendering: the worker's typed bindings, in `.gco.spec.json` order. `it.slot` renders each
   * one's fragments, resolving its target by kind. Undefined outside a worker's rendering.
   */
  bindings?: Binding[];
  /**
   * Component-scoped rendering: whether the worker takes the i18n part (`takesI18n`), which its base templates
   * branch on. Undefined outside a worker's rendering.
   */
  i18n?: boolean;
  /**
   * Component-scoped rendering: the worker's role (`workerRole`), which its base templates branch on. Undefined
   * outside a worker's rendering.
   */
  role?: WorkerRole;
  /** Component-scoped rendering: a host's class names, in `.gco.spec.json` order; empty for an HTTP worker. */
  classes?: string[];
  /** Class-file rendering (`add durable-object --class`): the class the files belong to. */
  className?: string;
  /** Class-file rendering: the class module's stem, `ChatRoom` giving `chat-room`. */
  stem?: string;
  /** Binding-fragment rendering (`it.slot`): the bound database the fragment renders for. */
  binding?: BindingTargetValue;
  /** DB-scoped rendering: the database name (e.g. "main") */
  dbName?: string;
  /** DB-scoped rendering: workspace-relative path to the DB directory */
  dbPath?: string;
  /** Schema-scoped rendering: the schema name (e.g. "public", "users") */
  schemaName?: string;
  dependencies?: TemplateDependencies;
  /**
   * Which component types the project holds (`componentTypesPresent`). `worker` counts HTTP workers only: every
   * reader gates an OpenAPI piece on it, and a host of Durable Object classes serves no HTTP API.
   */
  hasComponentType?: Partial<{
    website: boolean;
    worker: boolean;
    go: boolean;
  }>;
  /**
   * A Go service re-rendered without the example route: its project has deleted it, or never had it.
   */
  withoutExample?: boolean;
  /**
   * Root-scope rendering: whether the static `packages/openapi` workspace
   * package is emitted (true when an OpenAPI consumer — worker or go — exists).
   */
  hasOpenapiPackage?: boolean;
  /**
   * Root-scope rendering: worker/go components left unbound by an
   * ambiguous DB spec — there are ≥2 DBs of the type they would bind, so no
   * binding was auto-picked. Drives the README's "Unbound components"
   * section. Empty / undefined when every worker/go is bound or stateless.
   */
  unboundComponents?: UnboundComponentNotice[];
}

/**
 * A worker/go component left unbound by an ambiguous DB spec, as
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
      // The marks on a worker's generated file and wrangler region (`../generated/marks.ts`).
      marks: TEMPLATE_MARKS,
      // The project part of every Cloudflare Worker name (`./worker-names.ts`).
      workerPrefix: workerPrefix(context.projectName),
      // The dev stack's Postgres values, one source with compose.yaml (`./postgres-dev.ts`).
      postgresDev,
      // The rendered backend's API: its prefix and the spec it implements; undefined for any other render.
      api: backendApi(context),
      // The public backends of this graph with their prefixes, and those a caller generates a client of (`./api-prefix.ts`).
      publicBackends: () => publicBackends(context.components),
      apiOwners: () => apiOwners(context.components),
      // The module file of a host's class, without its extension (`../manifest/classes.ts`).
      classModuleStem,
      // Whether a component is a worker that serves HTTP, the test of every OpenAPI site (`isHttpWorker`).
      isHttpWorker,
      // The project's own Cloudflare token secret of each environment, by name (`../manifest/token-secret.ts`).
      tokenSecrets: tokenSecrets(context.cloudflareTokenSecret),
      // Where a website of this graph serves: its host, zone and base (`./website-host.ts`).
      websiteHost: (name: string) => websiteHost(name, context.components, context.domain),
      // Every host a website of this graph serves on, the project's domain first: an HTTP Worker's routes.
      siteHosts: () => siteHosts(context.components, context.domain),
      // The root README's language-UI paragraph per component type, which `add` writes too.
      languageUi: LANGUAGE_UI_PARAGRAPHS,
    });
    return rendered;
  }

  return source;
}

/** `it.api`: where the component being rendered serves its API and the spec it implements; none for another type. */
function backendApi({ componentName, components }: TemplateContext): (BackendSpec & { prefix: string | undefined }) | undefined {
  const component = components.find((c) => c.name === componentName);
  if (component === undefined || !isBackend(component)) return undefined;
  return { prefix: apiPrefix(component, components), ...backendSpec(component, components) };
}

/** The marks a template renders; their texts live in `../generated/marks.ts` alone. */
const TEMPLATE_MARKS = {
  generatedTs: GENERATED_TS_MARK,
  bindingsBegin: BINDINGS_BEGIN_MARK,
  bindingsEnd: BINDINGS_END_MARK,
} as const;

/** How `it.slot` lays out its fragments: `indent` prefixes each non-empty line; `separator` joins them inline. */
export interface SlotOptions {
  indent?: string;
  separator?: string;
}

type Slot = (name: string, options?: SlotOptions) => string;

const SLOT_CALL = /it\.slot\(\s*'([^']+)'/g;

/**
 * `it.slot(name, options)` for a template's source: the fragment the binding-kind table names for `name`, rendered
 * once per binding in `context.bindings`, in manifest order, with the binding's target, resolved by its kind, as
 * `it.binding`. Eta
 * renders synchronously, so every slot the source names is rendered here first. A slot name no binding kind fills
 * throws, bindings or none, so a misspelt slot never renders as an empty part.
 */
async function slotsFor(source: string, context: TemplateContext): Promise<Slot> {
  const rendered = new Map<string, string[]>();
  for (const [, name] of source.matchAll(SLOT_CALL)) {
    if (rendered.has(name!)) continue;
    if (!isKnownSlot(name!)) throw new Error(`no binding kind fills slot "${name}".`);
    const parts: string[] = [];
    for (const binding of context.bindings ?? []) {
      if (!kindFillsSlot(binding.kind, name!)) continue;
      const target = bindingTarget(binding, { databases: context.databases ?? [], components: context.components });
      parts.push(await renderTemplate(bindingFragmentPath(binding.kind, name!), { ...context, binding: target }));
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
