import path from 'node:path';
import { existsSync, readFileSync } from 'node:fs';
import { copyFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { hasMobileComponent, MOBILE_ONLY_CATALOGS } from './dependencies/named-catalogs.js';
import { overridesFor } from './dependencies/sources.js';
import { UPGRADE_HOWTO_URL } from './dependencies/upgrade-howto.js';
import {
  apiPrefix,
  areaProblem,
  assertNotReservedRouteName,
  backendSpec,
  firstPathSegments,
  isBackend,
  isWithoutArea,
} from './engine/api-prefix.js';
import { assertWorkerNamesFit } from './engine/worker-names.js';
import { siteHosts, websiteDomainProblem, websiteHost } from './engine/website-host.js';
import { findProjectRoot } from './manifest/find.js';
import { classModuleFile, classModuleStem, classNameProblem, hostClassName } from './manifest/classes.js';
import { journalFor, readCheckedManifest, readManifest, type ProjectManifest } from './manifest/read.js';
import { crossScriptProblem, i18nPartPieces } from './manifest/check.js';
import { BINDING_KIND_NAMES, type Binding, assertOnePostgresDatabase, bindableDbType, bindingEnvName, boundDatabaseNames, findBoundDatabase, resolveBoundDatabases, typedBindings, withBinding, withBoundDatabases } from './manifest/bindings.js';
import {
  appendComponent,
  appendDatabase,
  appendSchemaToDatabase,
  recordComponentI18n,
  recordHostClasses,
  replaceComponent,
  updateComponentBindings,
  withAddress,
  withHostClasses,
  withI18n,
  withWebsiteDomain,
  type BackendAddress,
} from './manifest/write.js';
import {
  WEBSITE_BASE_DEPENDENT_ETA,
  WEBSITE_MULTI_SUPPORT_FILES,
  MOBILE_API_CLIENTS_ETA,
  rescaffoldComponentEta,
  removeUnchangedSoleWebsiteFiles,
  rescaffoldComponentEtaFiles,
  rescaffoldUneditedDevProxy,
  scaffoldComponent,
  writeMissingComponentFiles,
} from './scaffold/component.js';
import { takesI18n } from './scaffold/layers.js';
import { POSTGRES_TABLES_FILE, scaffoldDatabaseResource, scaffoldSchemaDirectory } from './scaffold/database.js';
import {
  addSchemaToTablesTs,
  assertDatabaseName,
  assertPostgresSchemaName,
  firstSchemaFor,
} from './scaffold/postgres-schemas.js';
import { runGoModTidy } from './scaffold/go-mod-tidy.js';
import {
  updateWorkspace,
  updateWorkspaceForDatabase,
  POSTGRES_MIGRATE,
  POSTGRES_MIGRATE_NEEDED,
  type PostgresMigrateCatalogChange,
  type CatalogChange,
  type CatalogPlan,
  planCatalog,
  assertCatalogSufficient,
  applyCatalogPlan,
  postgresMigrateChange,
  ensureNamedCatalogs,
  assertNamedCatalogsComplete,
  ensureDependencyOverrides,
  assertDependencyOverridesWritable,
  ensurePeerAllowances,
  ensureBuildApprovals,
  assertComponentRulesWritable,
} from './scaffold/project-files/workspace.js';
import {
  updateCompose,
  updateComposeForDatabase,
  updateComposeForComponent,
  updateComposeForSchemas,
} from './scaffold/project-files/compose.js';
import { addD1SchemaBinding } from './scaffold/project-files/wrangler.js';
import {
  releasesAsNodePackage,
  updateReleasePlease,
  updateReleasePleaseManifest,
} from './scaffold/project-files/release-please.js';
import { updateLefthook } from './scaffold/project-files/lefthook.js';
import { assertWorkflowsWritable, renderWorkflows } from './scaffold/project-files/workflows.js';
import {
  PACKAGE_FILE,
  planWorkerBindingFiles,
  planWorkerGeneratedFiles,
  planWorkerI18nFiles,
  writeWorkerBindingFiles,
} from './scaffold/project-files/worker-bindings.js';
import { planClassModules, writesClassModule } from './scaffold/project-files/host-classes.js';
import { ensureLanguageUiParagraph } from './scaffold/project-files/readme-languages.js';
import { bringsE2e, e2eCatalogNames, renderE2ePackage } from './scaffold/project-files/e2e-package.js';
import { renderOpenapiPackage } from './scaffold/project-files/openapi-package.js';
import { bringsUiLibrary, uiLibraryCatalogNames, writeUiLibrary } from './scaffold/project-files/ui-library.js';
import { updateRootPackageJson } from './scaffold/update-root-package-json.js';
import { TEMPLATES_DIR } from './scaffold/templates-dir.js';
import {
  componentTypesPresent,
  isHost,
  isHttpWorker,
  renderTemplate,
  roleContext,
  workerRole,
  type Component,
  type TemplateContext,
} from './engine/template.js';
import { BINDING_KINDS } from './scaffold/binding-kinds.js';
import type { DatabaseResource, DatabaseType, GcoSpec } from './manifest/read.js';
import { assertProductSyncable, projectI18nTool, requireMaxTierShape, syncProduct } from './i18n/product.js';
import { addWebsiteMessages } from './i18n/website-messages.js';
import type { AddedMessages } from './i18n/website-messages.js';
import {
  componentCatalogNames,
  databaseCatalogNames,
  rootCatalogNames,
  rootToolNames,
  writtenCatalogNames,
} from './scaffold/catalog-names.js';
import { withRollback } from './scaffold/rollback.js';

export type ComponentType = Component['type'];

/**
 * Cross-cutting hooks that fire after a successful `add*` flow. Today only
 * the component branch emits release-please / lefthook / workflow updates;
 * database and schema additions intentionally opt out (DBs are private and
 * not release targets). The dispatch lives in one place so the asymmetry is
 * structural rather than accidental — future enrollment is a single flip.
 */
type AfterAddKind = 'component' | 'database' | 'schema';

interface AfterAddComponentPayload {
  component: Component;
  hadWorkerOrGoBefore: boolean;
  bringsLibrary: boolean;
  hasComponentType: { website: boolean; worker: boolean; go: boolean };
  context: TemplateContext;
  skipWorkflowRender: boolean;
  everyWebsiteCalls: boolean;
}

interface AfterAddResult {
  workflowFiles: string[];
  /** `updateReleasePlease`'s warning, or `null`. See `AddComponentResult`. */
  releaseLabelWarning: string | null;
}

async function afterAddComponent(
  projectRoot: string,
  payload: AfterAddComponentPayload,
): Promise<AfterAddResult> {
  const releaseLabelWarning = await updateReleasePlease(projectRoot, payload.component);
  await updateReleasePleaseManifest(projectRoot, payload.component);
  // `packages/openapi` is a static root package emitted whenever the project
  // gains an OpenAPI consumer (worker → orval, go → oapi-codegen). The
  // `openapi-ci.yml` workflow and the `openapi-codegen-check` lefthook hook
  // below both reference it, so it must exist on disk by the time they are
  // emitted on the first worker/go `add`. On every subsequent worker/go add
  // the helper re-renders ONLY `config.yaml` against the updated component
  // graph (so `openapi-build` enrolls every worker AND every go surface);
  // the other files are graph-independent stubs and stay untouched.
  if (payload.hasComponentType.worker || payload.hasComponentType.go) {
    await renderOpenapiPackage(projectRoot, payload.context, { everyApi: payload.everyWebsiteCalls });
  }
  // Root `package.json` is rendered ONCE in `create` mode (with the final
  // component graph) but ONCE in `add` mode at project init (with zero
  // components), so the worker/go-gated openapi scripts + toolkit devDep
  // never appear in add-built scaffolds. Run on EVERY add, not just worker/go:
  // the helper carries the ungated `issues:*` block too, which a website- or
  // mobile-only project must also get, and which a project scaffolded before
  // that block existed has to be repaired into. The helper does its own
  // per-block gating and is idempotent, so repeat adds are no-ops.
  await updateRootPackageJson(projectRoot, payload.component);
  await updateLefthook(projectRoot, payload.component, {
    hadWorkerOrGoBefore: payload.hadWorkerOrGoBefore,
    bringsLibrary: payload.bringsLibrary,
    hasComponentType: payload.hasComponentType,
  });
  const workflowFiles = payload.skipWorkflowRender
    ? []
    : await renderWorkflows(projectRoot, payload.context);
  return { workflowFiles, releaseLabelWarning };
}

async function afterAdd(
  projectRoot: string,
  kind: AfterAddKind,
  payload: AfterAddComponentPayload | null,
): Promise<AfterAddResult> {
  await writePackagesReadme(projectRoot);
  if (kind === 'component') {
    if (!payload) {
      throw new Error('afterAdd("component", ...) requires a payload');
    }
    return afterAddComponent(projectRoot, payload);
  }
  // 'database' and 'schema': no cross-cutting hooks today. The seam is in
  // place so future enrollment (e.g. release-please for D1 schema packages)
  // requires changing only this dispatch.
  return { workflowFiles: [], releaseLabelWarning: null };
}

/** `packages/README.md`, relative to the project root and to the root templates. */
const PACKAGES_README = path.join('packages', 'README.md');

/**
 * Write `packages/README.md` when the project lacks it, as `create` writes it: the worker and D1 Dockerfiles copy
 * `packages/` whole, so the directory exists in a project with no package yet. A README the product holds is kept.
 */
async function writePackagesReadme(projectRoot: string): Promise<void> {
  const dest = path.join(projectRoot, PACKAGES_README);
  if (existsSync(dest)) return;
  await mkdir(path.dirname(dest), { recursive: true });
  await copyFile(path.join(TEMPLATES_DIR, 'root', PACKAGES_README), dest);
}

/**
 * Write `e2e/<worker>.smoke.e2e.test.ts`, the health check of a public worker `add` brings: `e2e/smoke.e2e.test.ts`
 * covers one worker only, the one `create` had. Returns the files written: none for a worker with no public address, for a
 * project without `e2e/`, and for one that already has the file.
 */
async function writeWorkerSmokeTest(projectRoot: string, component: Component, context: TemplateContext): Promise<string[]> {
  const rel = path.join('e2e', `${component.name}.smoke.e2e.test.ts`);
  const dest = path.join(projectRoot, rel);
  const isPublic = component.type === 'worker' && apiPrefix(component, context.components) !== undefined;
  if (!isPublic || !existsSync(path.dirname(dest)) || existsSync(dest)) return [];
  const template = path.join(TEMPLATES_DIR, 'components', 'worker', 'smoke.e2e.test.ts.eta');
  await writeFile(dest, await renderTemplate(template, context), 'utf-8');
  return [rel];
}

/** The starter smoke test: the first website, Go service and worker of the project. */
export const SMOKE_TEST = 'e2e/smoke.e2e.test.ts';

/**
 * Render the starter smoke test again when the added component changes it. It is the user's to extend, so one that is
 * not what the scaffold wrote is kept. That may be for fewer components than the project has: an `add` before this one
 * left the file alone. A worker with a smoke test of its own is not in it. Returns undefined when there is nothing to
 * change.
 */
async function updateSmokeTest(
  projectRoot: string,
  componentsBefore: readonly Component[],
  context: TemplateContext,
): Promise<'updated' | 'kept' | undefined> {
  const dest = path.join(projectRoot, SMOKE_TEST);
  const current = await readTextOrNull(dest);
  if (current === null) return undefined;
  const template = path.join(TEMPLATES_DIR, 'root', `${SMOKE_TEST}.eta`);
  const render = (components: readonly Component[]): Promise<string> =>
    renderTemplate(template, {
      ...context,
      components: components.filter((c) => !existsSync(path.join(projectRoot, 'e2e', `${c.name}.smoke.e2e.test.ts`))),
    });
  const next = await render(context.components);
  if (current === next || next === (await render(componentsBefore))) return undefined;
  for (let count = componentsBefore.length; count >= 0; count -= 1) {
    if (current !== (await render(componentsBefore.slice(0, count)))) continue;
    await writeFile(dest, next, 'utf-8');
    return 'updated';
  }
  return 'kept';
}

/** The `openapi-codegen-check` hook's manifest, relative to the project root. */
const OPENAPI_CONFIG_PATH = path.join('packages', 'openapi', 'config.yaml');

/** A file's text, or `null` when it does not exist. */
async function readTextOrNull(file: string): Promise<string | null> {
  return existsSync(file) ? readFile(file, 'utf-8') : null;
}

/**
 * Plan the project's default catalog for `names`, read by `catalog-names.ts` for the files an `add` is about to write
 * or edit, and for the root tools that read them (`rootToolNames`, by the `component` an `add` creates), and refuse an
 * entry a release line behind before anything is written (`assertCatalogSufficient`). The
 * caller writes the plan with `applyCatalogPlan` among its own writes.
 */
async function checkedCatalogPlan(
  projectRoot: string,
  names: Iterable<string>,
  component?: Pick<Component, 'type'>,
): Promise<CatalogPlan> {
  const plan = await planCatalog(projectRoot, names, rootToolNames(component));
  assertCatalogSufficient(projectRoot, plan);
  return plan;
}

/** A result's catalog fields: every line written, and postgres-migrate's alone in the shape its message reads. */
function withPostgresMigrateChange(
  changes: CatalogChange[],
): { catalogChanges: CatalogChange[]; catalogChange?: PostgresMigrateCatalogChange } {
  const catalogChange = postgresMigrateChange(changes);
  return catalogChange === undefined ? { catalogChanges: changes } : { catalogChanges: changes, catalogChange };
}

/** Every name a worker's `package.json` holds as the files an `add` plans for it leave it (`planWorker*Files`). */
function plannedPackageNames(files: Map<string, string>): string[] {
  const next = files.get(PACKAGE_FILE);
  return next === undefined ? [] : writtenCatalogNames(next);
}

/**
 * The root `.dockerignore` entries a worker image needs. Its dev stage copies the whole `edge/` tree, so without them
 * every worker's local `node_modules/` would be laid over the image's install and its `.wrangler/` local state would
 * seed the container's state volume; an SSR website's `.cloudflare/` (its Build Output) is a build product too. The
 * template ships all three; a project made before it gains them on its next `add`.
 */
export const DOCKERIGNORE_ENTRIES = ['**/node_modules/', '**/.wrangler/', '**/.cloudflare/'] as const;

/**
 * Write each of `DOCKERIGNORE_ENTRIES` the project's root `.dockerignore` lacks at its end, creating the file when
 * there is none, and return what was written; a file that has them all is left unchanged.
 */
export async function ensureDockerIgnoreEntries(projectRoot: string): Promise<string[]> {
  const file = path.join(projectRoot, '.dockerignore');
  const content = existsSync(file) ? await readFile(file, 'utf-8') : '';
  const present = new Set(content.split('\n').map((line) => line.trim()));
  const missing = DOCKERIGNORE_ENTRIES.filter((entry) => !present.has(entry));
  if (missing.length === 0) return [];
  const separator = content === '' || content.endsWith('\n') ? '' : '\n';
  await writeFile(file, `${content}${separator}${missing.join('\n')}\n`, 'utf-8');
  return missing;
}

/** Resolve a component's bound DBs (manifest names → DatabaseResource entries); see `resolveBoundDatabases`. */
export function resolveComponentDatabases(
  component: Component,
  allDatabases: DatabaseResource[],
): DatabaseResource[] {
  return resolveBoundDatabases(component, allDatabases);
}

/**
 * Infer an implicit binding for a worker/go component: if the component has no
 * explicit `databases` field AND exactly one DB of the matching type exists,
 * bind it. Otherwise return [] (no binding). Callers skip it for a host, which
 * binds a D1 only when asked.
 */
export function inferImplicitBinding(
  componentType: ComponentType,
  allDatabases: DatabaseResource[],
): string[] {
  const dbType = bindableDbType(componentType);
  if (!dbType) return [];
  const matching = allDatabases.filter((d) => d.type === dbType);
  return matching.length === 1 ? [matching[0]!.name] : [];
}

/**
 * A worker/go component left UNBOUND because its `--components` spec was
 * ambiguous — there are ≥2 DBs of the type it would bind (d1 for workers,
 * postgres for go), so the "no auto-pick on ambiguity" rule
 * declined to pick one. This is the discoverability signal for it: a
 * worker/go with NO DBs of its type at all is intentionally stateless and is
 * NOT reported here — only the ambiguous case (≥2 candidates, none picked).
 */
export interface AmbiguouslyUnboundComponent {
  /** The unbound component. */
  component: Component;
  /** The DB type it would bind (`d1` for workers, `postgres` for go). */
  dbType: DatabaseType;
  /** Names of the ≥2 candidate DBs the user must choose between. */
  candidateDbNames: string[];
}

/**
 * Compute the set of worker/go components that were left unbound by an
 * ambiguous DB spec — i.e. the component has an empty `databases` binding AND
 * there are ≥2 DBs of the type it would bind. A worker/go with zero DBs of
 * its type is intentionally stateless and is excluded.
 */
export function findAmbiguouslyUnbound(
  components: Component[],
  allDatabases: DatabaseResource[],
): AmbiguouslyUnboundComponent[] {
  const unbound: AmbiguouslyUnboundComponent[] = [];
  for (const component of components) {
    const dbType = bindableDbType(component.type);
    // A host binds a D1 only when asked, so it is never left unbound by ambiguity.
    if (!dbType || isHost(component)) continue;
    if (boundDatabaseNames(component).length > 0) continue;
    const candidates = allDatabases.filter((d) => d.type === dbType);
    if (candidates.length >= 2) {
      unbound.push({
        component,
        dbType,
        candidateDbNames: candidates.map((d) => d.name),
      });
    }
  }
  return unbound;
}

/**
 * Render the human-readable unbound-discoverability notice as a list of
 * lines. Shared by the `create` and `add` CLI paths. Returns `[]` when the
 * unbound list is empty (caller prints nothing).
 */
export function formatUnboundNotice(
  unbound: AmbiguouslyUnboundComponent[],
): string[] {
  if (unbound.length === 0) return [];
  const lines: string[] = [
    'Unbound components — ambiguous database spec, no binding auto-picked:',
  ];
  for (const { component, dbType, candidateDbNames } of unbound) {
    lines.push(
      `  ${component.type}/${component.name} has no ${dbType} binding (candidates: ${candidateDbNames.join(', ')}).`,
    );
    lines.push(
      component.type === 'worker'
        ? `    Wire it up: create-gco-app add binding ${component.name} ${dbType} <${dbType}-name>`
        : `    Wire it up: create-gco-app add binding ${component.name} <${dbType}-name>`,
    );
  }
  return lines;
}

/**
 * Resolve the filesystem path for a component given its type and name.
 *
 * | Type     | Name          | Path                       |
 * |----------|---------------|----------------------------|
 * | website | main          | website/main              |
 * | worker   | notifications | edge/workers/notifications |
 * | go       | payments      | server/payments            |
 * | mobile   | app           | mobile/app                 |
 */
export function resolveComponentPath(type: ComponentType, name: string): string {
  switch (type) {
    case 'website':
      return `website/${name}`;
    case 'worker':
      return `edge/workers/${name}`;
    case 'go':
      return `server/${name}`;
    case 'mobile':
      return `mobile/${name}`;
  }
}

/**
 * Resolve the filesystem path for a DB resource given its type and name.
 *
 * | Type     | Name   | Path                  |
 * |----------|--------|-----------------------|
 * | d1       | main   | edge/d1/main          |
 * | postgres | main   | server/postgres/main  |
 */
export function resolveDatabasePath(type: DatabaseType, name: string): string {
  switch (type) {
    case 'd1':
      return `edge/d1/${name}`;
    case 'postgres':
      return `server/postgres/${name}`;
  }
}

export interface AddComponentOptions {
  /** Override the project root (defaults to walking up from cwd) */
  projectRoot?: string;
  /** Skip running pnpm install after scaffolding */
  skipInstall?: boolean;
  /** Skip workflow rendering (used by createProject(), which renders once at the end) */
  skipWorkflowRender?: boolean;
  /** Skip the project check (used by createProject(), which checks its finished tree once at the end) */
  skipProjectCheck?: boolean;
  /** Skip `gco-i18n sync` (used by createProject(), which syncs once at the end) */
  skipI18nSync?: boolean;
  /** Write no smoke test (createProject() renders `e2e/smoke.e2e.test.ts` from the whole component list) */
  skipSmokeTest?: boolean;
  /** Skip `go mod tidy` for a go component (createProject() passes its `goModTidy: false`) */
  skipGoModTidy?: boolean;
  /** Name this API in every website's `calls` (createProject() makes its websites and APIs together) */
  everyWebsiteCalls?: boolean;
  /**
   * Explicit database bindings for this component. Workers bind D1 names;
   * go services bind postgres names. If omitted, the component inherits
   * an implicit single-DB binding when exactly one DB of the matching type
   * exists in the manifest.
   */
  databases?: string[];
  /**
   * Give the worker the i18n part (`add worker <name> --i18n`): its manifest entry records `"i18n": true`. A worker
   * that shows people no text leaves it off. For a worker alone: the CLI refuses `--i18n` on any other type.
   */
  i18n?: boolean;
  /**
   * Make the worker a host of these Durable Object classes (`create --durable-object`, `add durable-object`): its
   * manifest entry records `"role": "durable-object"` and `classes`, and each class gets its module. For a worker
   * alone.
   */
  classes?: string[];
  /**
   * Serve the website at the root of this host of its own (`add website <name> --domain <host>`): its manifest entry
   * records `"domain"`, and it keeps `/` whatever other websites the project holds (`websiteHost`). For a website
   * alone.
   */
  domain?: string;
  /**
   * Serve the backend at `/api/<area>` (`add worker|go <name> --area <area>`): its manifest entry records `"area"`,
   * and its API is `packages/openapi/<area>.yaml`. A backend with neither this nor `internal` keeps the address of a
   * project from before areas (`apiPrefix`); the command refuses it.
   */
  area?: string;
  /** Give the backend no public address (`--internal`): its manifest entry records `"internal": true`. */
  internal?: true;
}

export interface AddComponentResult {
  projectRoot: string;
  component: Component;
  scaffoldedFiles: string[];
  workflowFiles: string[];
  /** The shared messages a new website's files use that this add wrote into `i18n/`. Undefined for any other type. */
  addedMessages?: AddedMessages;
  /**
   * Base-dependent files rewritten in SIBLING website components because this
   * add took the project off the root base (1 website → 2). Empty in every
   * other case. The `add` CLI names them, because they are generated files a
   * long-lived project may have edited.
   */
  rebasedFiles: string[];
  /**
   * The spec this backend implements, when the project had written it already: `add` read it and left it as it was, so
   * the component's example code may not match it yet. Undefined when `add` wrote the spec.
   */
  keptSpec?: string;
  /**
   * Files re-rendered in EXISTING websites and mobile apps because this add gave the project a public API: each
   * website's dev proxy, and each app's list of API clients (`MOBILE_API_CLIENTS_ETA`). Empty in every other case.
   */
  rewiredFiles: string[];
  /** The dev proxies this add left as they are, since they were edited: the new API is not in them. */
  keptDevProxies: string[];
  /**
   * What this add did to the starter smoke test, which it changes: `updated` it, or `kept` it since it was edited.
   * Undefined when the added component changes nothing there, or the project has no such file.
   */
  smokeTest?: 'updated' | 'kept';
  /**
   * `packages/openapi/config.yaml` differs after this add from before it, created included. It is the
   * `openapi-codegen-check` hook's glob, and `add` runs neither install nor codegen, so the `add` CLI says to run both.
   */
  openapiConfigChanged: boolean;
  /**
   * This add enrolled the component in `release-please-config.json` as a `node` package, whose `release-deps.txt`
   * `add` does not write: it runs no install, so the lockfile lacks the new importer. The `add` CLI says to run
   * `scripts/release-deps.mjs` once it has.
   */
  releaseDepsPending: boolean;
  /**
   * Build-output directories deleted in SIBLING website components because the
   * same transition moved their `outDir`. Empty whenever `rebasedFiles` is.
   * See `discardStaleBuildOutput`.
   */
  removedBuildOutput: string[];
  /**
   * Generated files deleted in SIBLING website components because only a sole
   * website has them (`SOLE_WEBSITE_ONLY_ETA`) and they were unedited. An
   * edited one is reported in `staleAfterRebase` instead.
   */
  removedFiles: string[];
  /**
   * Files the same transition invalidated that the scaffolder deliberately did
   * NOT rewrite, because they are user-owned rather than generated. Empty
   * whenever `rebasedFiles` is. See `staleAfterRebase`. On the same 1 → 2 transition, `compose.yaml` is named
   * when the first website's Traefik router rule was edited and so left as it was.
   */
  staleAfterRebase: string[];
  /**
   * Set when the just-added worker/go component was left unbound by an
   * ambiguous DB spec (≥2 DBs of the type it would bind, no explicit
   * binding). The `add` CLI prints a discoverability notice for it.
   * `null` when the component is bound or intentionally stateless.
   */
  ambiguouslyUnbound: AmbiguouslyUnboundComponent | null;
  /**
   * The routes each existing public Worker lacks on the host of a website this add gave a domain of its own: such a
   * Worker is routed on every host a website serves on (`siteHosts`), and its `wrangler.toml` is the user's, so `add`
   * names the routes instead of rewriting it. Empty for any other add.
   */
  workerRoutesToAdd: WorkerRoutesToAdd[];
  /** The root README gained this type's language-UI paragraph (`ensureLanguageUiParagraph`); the `add` CLI says so. */
  readmeParagraphAdded: boolean;
  /**
   * Set when the project's `release-please-config.json` carries an owner-written
   * `extra-label` that lacks `bot`: every release pull request will then fail the
   * scaffolded `Issue Reference` check. The value is left as written; the `add` CLI
   * prints this line. `null` otherwise.
   */
  releaseLabelWarning: string | null;
  /** A go component bound to Postgres: the postgres-migrate catalog entry written, when the project's admitted anything below the scaffold's floor. */
  catalogChange?: PostgresMigrateCatalogChange;
  /**
   * Every line this add wrote into the project's default catalog, postgres-migrate's included; the `add` CLI prints
   * each.
   */
  catalogChanges: CatalogChange[];
}

/**
 * The Postgres databases whose installed postgres-migrate a go component's
 * rendered `Makefile` reads `goose-version` from: its bound ones. Empty for any
 * other component type, whose templates never read it.
 */
function goGooseVersionDatabases(type: ComponentType, componentDatabases: DatabaseResource[]): DatabaseResource[] {
  return type === 'go' ? componentDatabases.filter((d) => d.type === 'postgres') : [];
}

/**
 * Before a go component's `Makefile` that reads `goose-version` is rendered
 * against `databases`: refuse a migration image that predates the catalog raise
 * below. Raising the catalog alone would leave that image building a goose
 * postgres-migrate 3.1.0 refuses.
 */
async function assertGooseVersionReadable(
  projectRoot: string,
  databases: DatabaseResource[],
  then: string,
): Promise<void> {
  for (const db of databases) {
    await assertMigrationImageIsCurrent(projectRoot, db, then);
  }
}

/**
 * Orchestrate the full `add component` flow:
 * 1. Find project root
 * 2. Read manifest
 * 3. Validate (no duplicate type+name)
 * 4. Resolve component path
 * 5. Scaffold component directory from templates
 * 5b. Run `go mod tidy` for go components (generates `go.sum`)
 * 6. Update config files (workspace, compose, release-please, lefthook)
 * 7. Append component to manifest
 */
export async function addComponent(
  type: ComponentType,
  name: string,
  options: AddComponentOptions = {},
): Promise<AddComponentResult> {
  // 1. Find project root
  const projectRoot =
    options.projectRoot ?? (await findProjectRoot(process.cwd()));

  // 2. Read manifest
  const manifest = await (options.skipProjectCheck ? readManifest : readCheckedManifest)(projectRoot);

  // A localized component reads its languages from what `gco-i18n sync` writes, so refuse a spec `sync` cannot
  // read before any file is written.
  if (type !== 'go') {
    requireMaxTierShape(manifest.spec.i18n, path.join(projectRoot, '.gco.spec.json'));
  }

  // 3. Validate — no duplicate name, whatever the type: the language spec keys components by name (`gco-i18n sync`
  // refuses a duplicate), and `addBinding` looks a component up by name alone.
  const duplicate = manifest.spec.components.find((c) => c.name === name);
  if (duplicate) {
    throw new Error(
      `Component "${type}/${name}" already exists in the manifest (path: ${duplicate.path})` +
        (duplicate.type === type ? '' : `: a component name is unique across types; pick another name`),
    );
  }

  if (options.domain !== undefined) {
    if (type !== 'website') throw new Error(`Only a website has a domain of its own; "${type}/${name}" is not one.`);
    const problem = websiteDomainProblem(name, options.domain, manifest.spec.domain, manifest.spec.components);
    if (problem !== undefined) throw new Error(`Cannot give website "${name}" the domain ${problem}.`);
  }

  // Before anything is written: the Worker names this component deploys to must fit Cloudflare.
  assertWorkerNamesFit(manifest.name, [{ type, name }]);
  assertNotReservedRouteName(type, name);
  // 4. Resolve component path
  const componentPath = resolveComponentPath(type, name);

  if (existsSync(path.join(projectRoot, componentPath))) {
    throw new Error(
      `Component "${type}/${name}" already exists on disk at ${componentPath}`,
    );
  }

  // Resolve bindings: explicit > implicit single-DB > none.
  const dbType = bindableDbType(type);
  let bindings: string[] | undefined;
  if (options.databases !== undefined) {
    if (dbType === null && options.databases.length > 0) {
      throw new Error(
        `Component type "${type}" cannot bind databases.`,
      );
    }
    for (const dbName of options.databases) {
      const db =
        findBoundDatabase(type, manifest.spec.databases, dbName) ??
        manifest.spec.databases.find((d) => d.name === dbName);
      if (!db) {
        throw new Error(
          `Cannot bind component "${type}/${name}" to database "${dbName}": no such database in the manifest.`,
        );
      }
      if (dbType && db.type !== dbType) {
        throw new Error(
          `Component "${type}/${name}" can only bind databases of type "${dbType}"; "${dbName}" is "${db.type}".`,
        );
      }
    }
    bindings = options.databases;
  } else if (dbType && options.classes === undefined) {
    // A host binds a D1 only when asked: its classes keep their own storage.
    const implicit = inferImplicitBinding(type, manifest.spec.databases);
    bindings = implicit.length > 0 ? implicit : undefined;
  }

  const bare = withAddress({ type, name, path: componentPath }, options);
  const plain = options.classes === undefined ? bare : withHostClasses(bare, options.classes);
  const placed = options.domain === undefined ? plain : withWebsiteDomain(plain, options.domain);
  const unbound = options.i18n === true ? withI18n(placed) : placed;
  const component = bindings ? withBoundDatabases(unbound, bindings) : unbound;

  // Build template context
  const allComponentsAfterAdd = [...manifest.spec.components, component];
  const addressProblem = isWithoutArea(component)
    ? undefined
    : areaProblem(component, allComponentsAfterAdd, (c) => specPathSegments(projectRoot, c, component));
  if (addressProblem !== undefined) throw new Error(`Nothing added: ${addressProblem}.`);

  const hasComponentType = componentTypesPresent(allComponentsAfterAdd);

  const componentDatabases = resolveComponentDatabases(
    component,
    manifest.spec.databases,
  );

  const context: TemplateContext = {
    projectName: manifest.name,
    org: manifest.spec.org,
    orgRepo: `${manifest.spec.org}/${manifest.name}`,
    domain: manifest.spec.domain,
    cloudflareTokenSecret: manifest.spec.cloudflareTokenSecret,
    componentName: name,
    componentPath,
    components: allComponentsAfterAdd,
    databases: manifest.spec.databases,
    componentDatabases,
    bindings: typedBindings(component),
    i18n: takesI18n(component),
    ...roleContext(component),
    hasComponentType,
  };

  // Refuse now, not at step 6: the workspace amendment below is the one step
  // that can refuse on the project's own file, and by then the component's
  // directory would already be on disk. The migration image is checked here too,
  // before the catalog raise at step 6.
  const gooseVersionDatabases = goGooseVersionDatabases(type, componentDatabases);
  await assertGooseVersionReadable(projectRoot, gooseVersionDatabases, 'add the component');
  await assertDependencyOverridesWritable(
    projectRoot,
    allComponentsAfterAdd,
    manifest.spec.databases,
  );
  await assertComponentRulesWritable(projectRoot, component);
  const bringsLibrary = bringsUiLibrary(projectRoot, component, manifest.spec.components);
  if (!(options.skipWorkflowRender ?? false)) await assertWorkflowsWritable(projectRoot, context, bringsLibrary);

  // The catalog entries the files below name, and the product's languages as they stand, both before the first write:
  // the files below add a component and change no existing one's i18n rows, so a row of the project as it stands that
  // refuses would refuse after them too.
  const namedCatalogs = hasMobileComponent([component]) ? MOBILE_ONLY_CATALOGS : [];
  await assertNamedCatalogsComplete(projectRoot, namedCatalogs);
  const bringsSuite = bringsE2e(projectRoot, manifest.spec.components, allComponentsAfterAdd);
  const catalogPlan = await checkedCatalogPlan(projectRoot, [
    ...(await componentCatalogNames(component, context)),
    ...(bringsSuite ? await e2eCatalogNames(context) : []),
    ...(await rootCatalogNames(projectRoot, component, context)),
    ...(bringsLibrary ? await uiLibraryCatalogNames() : []),
    ...(gooseVersionDatabases.length > 0 ? [POSTGRES_MIGRATE] : []),
  ], component);
  const syncs = component.type !== 'go' && !(options.skipI18nSync ?? false);
  // One tool for this preflight and the sync at step 9, so the two judge the project alike.
  const i18nTool = syncs ? await projectI18nTool(projectRoot) : undefined;
  if (i18nTool !== undefined) assertProductSyncable(projectRoot, i18nTool);

  const openapiConfigPath = path.join(projectRoot, OPENAPI_CONFIG_PATH);
  const openapiConfigBefore = await readTextOrNull(openapiConfigPath);

  // A preflight row that reads the written files refuses only in the sync at step 9: the writes before it are then
  // undone, so a refusal leaves the project as it was (gco-devkit#1385).
  const write = async () => {
    // 5. Scaffold component directory
    const { componentFiles, keptSpec } = await scaffoldComponent(
      projectRoot,
      component,
      context,
    );
    // 5. A host's class modules, one per class: each written once, here or by `add durable-object --class`.
    if (isHost(component)) {
      const modules = await planClassModules(path.join(projectRoot, componentPath), component.classes ?? [], context, {
        example: true,
      });
      await writeWorkerBindingFiles(path.join(projectRoot, componentPath), modules);
      componentFiles.push(...[...modules.keys()].map((rel) => path.join(componentPath, rel)));
    }

    let smokeTest: AddComponentResult['smokeTest'];
    // The suite's own smoke test already covers the whole component list.
    if (bringsSuite) componentFiles.push(...(await renderE2ePackage(projectRoot, context)));
    else if (!(options.skipSmokeTest ?? false)) {
      componentFiles.push(...(await writeWorkerSmokeTest(projectRoot, component, context)));
      smokeTest = await updateSmokeTest(projectRoot, manifest.spec.components, context);
    }

    // 5a. A second website takes the project off the root base, so the websites
    // that were rendered as the sole one have to be re-rendered, and the build
    // output they emitted under the old base has to go. See
    // `rebaseSiblingWebsites`.
    const { rebasedFiles, removedBuildOutput, removedFiles } = await rebaseSiblingWebsites(
      projectRoot,
      component,
      manifest.spec.components,
      context,
    );
    const { rewiredFiles, keptDevProxies } = await rewireApiCallers(
      projectRoot,
      component,
      manifest.spec.components,
      context,
    );

    // 5b. Go components ship a rendered `go.mod` but no `go.sum`. Run
    // `go mod tidy` now so transitive deps (pgx/v5/pgxpool, otel/semconv,
    // caarlos0/env/v11, …) are downloaded before the first `make quality`.
    // Tolerant: missing `go` warns and continues.
    if (component.type === 'go' && !(options.skipGoModTidy ?? false)) {
      await runGoModTidy(path.join(projectRoot, componentPath));
    }

    // 6. Update config files
    await updateWorkspace(projectRoot, component);
    if (bringsLibrary) componentFiles.push(...(await writeUiLibrary(projectRoot)));
    // A mobile component arriving after `create` brings its named catalogs with
    // it; the notifier's caller is re-rendered from the same updated component
    // list a few lines below, and H1 reads the two together.
    await ensureNamedCatalogs(projectRoot, namedCatalogs);
    // The first component of a root-only project brings the dependency floors
    // (gco-devkit#593); a no-op once present.
    await ensureDependencyOverrides(projectRoot, allComponentsAfterAdd, manifest.spec.databases);
    await ensurePeerAllowances(projectRoot, component);
    await ensureBuildApprovals(projectRoot, component);
    await applyCatalogPlan(projectRoot, catalogPlan);
    const { keptRouterRules } = await updateCompose(
      projectRoot,
      component,
      manifest.spec.databases,
      allComponentsAfterAdd,
    );
    // The root README's paragraph on this type's language UI, which `create` writes for each type it scaffolds.
    const readmeParagraphAdded = await ensureLanguageUiParagraph(projectRoot, component.type);

    // 7. Cross-cutting hooks (release-please / lefthook / workflows)
    // An HTTP worker or a go service: what consumes `packages/openapi` (`componentTypesPresent`).
    const before = componentTypesPresent(manifest.spec.components);
    const hadWorkerOrGoBefore = before.worker || before.go;
    const { workflowFiles, releaseLabelWarning } = await afterAdd(projectRoot, 'component', {
      component,
      hadWorkerOrGoBefore,
      bringsLibrary,
      hasComponentType,
      context,
      skipWorkflowRender: options.skipWorkflowRender ?? false,
      everyWebsiteCalls: options.everyWebsiteCalls ?? false,
    });

    // 8. Append component to manifest
    await appendComponent(projectRoot, manifest, component);

    // 9. Write the new component's locale modules, catalogs and format data, and their hashes in the lock. A website's
    // files use messages the project may lack: without the picker's, the sync writes no `picker-table.ts`.
    const addedMessages =
      i18nTool !== undefined && component.type === 'website' ? addWebsiteMessages(projectRoot, i18nTool) : undefined;
    if (i18nTool !== undefined) syncProduct(projectRoot, i18nTool);
    return {
      addedMessages,
      componentFiles,
      keptSpec,
      smokeTest,
      rebasedFiles,
      removedBuildOutput,
      removedFiles,
      rewiredFiles,
      keptDevProxies,
      keptRouterRules,
      workflowFiles,
      releaseLabelWarning,
      readmeParagraphAdded,
    };
  };
  const {
    addedMessages,
    componentFiles,
    keptSpec,
    smokeTest,
    rebasedFiles,
    removedBuildOutput,
    removedFiles,
    rewiredFiles,
    keptDevProxies,
    keptRouterRules,
    workflowFiles,
    releaseLabelWarning,
    readmeParagraphAdded,
  } = syncs ? await withRollback(projectRoot, write) : await write();

  const openapiConfigChanged = (await readTextOrNull(openapiConfigPath)) !== openapiConfigBefore;

  // Report when this worker/go was left unbound by an ambiguous DB spec.
  const ambiguouslyUnbound =
    findAmbiguouslyUnbound([component], manifest.spec.databases)[0] ?? null;

  return {
    projectRoot,
    component,
    scaffoldedFiles: componentFiles,
    ...(addedMessages === undefined ? {} : { addedMessages }),
    ...(keptSpec === undefined ? {} : { keptSpec }),
    ...(smokeTest === undefined ? {} : { smokeTest }),
    workflowFiles,
    rebasedFiles,
    rewiredFiles,
    keptDevProxies,
    openapiConfigChanged,
    releaseDepsPending: releasesAsNodePackage(component),
    removedBuildOutput,
    removedFiles,
    staleAfterRebase: [
      ...staleAfterRebase(projectRoot, manifest.spec.components, rebasedFiles),
      ...(await staleWebsitesHelper(projectRoot, component)),
      // An edited router rule of the first website still matches the root its base has left.
      ...(keptRouterRules.length > 0 ? ['compose.yaml'] : []),
    ],
    ambiguouslyUnbound,
    releaseLabelWarning,
    workerRoutesToAdd: await workerRoutesToAdd(projectRoot, component, manifest.spec.components, manifest.spec.domain),
    readmeParagraphAdded,
    ...withPostgresMigrateChange(catalogPlan.changes),
  };
}

/**
 * Refuse a Worker or a Go service that names neither `area` nor `internal`: `addComponent` would give it the address
 * of a project from before areas.
 */
export function assertAddress(type: ComponentType, name: string, address: BackendAddress): void {
  const component = withAddress({ type, name, path: '' }, address);
  if (!isWithoutArea(component)) return;
  throw new Error(`Nothing added: ${areaProblem(component, [], () => [])}.`);
}

/**
 * The first path segments of the spec of `backend`, an area component. The spec of `added` may not be written yet; a
 * component the project already holds without its spec cannot be checked, so that refuses.
 */
function specPathSegments(projectRoot: string, backend: Component, added: Component): string[] {
  const { source } = backendSpec(backend, [backend]);
  const file = path.join(projectRoot, source);
  if (!existsSync(file)) {
    if (backend.name === added.name) return [];
    throw new Error(
      `${source} is missing: it lists the paths ${backend.type} "${backend.name}" serves, which a nested area is ` +
        `checked against. Restore it, then rerun.`,
    );
  }
  try {
    return firstPathSegments(readFileSync(file, 'utf-8'));
  } catch (error) {
    throw new Error(`Cannot parse ${source}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/** An HTTP Worker's `wrangler.toml` and the route entries it lacks in its staging and production `routes`. */
export interface WorkerRoutesToAdd {
  /** The Worker's `wrangler.toml`, relative to the project root. */
  file: string;
  /** The entry for `[env.staging]`'s `routes`. */
  staging: string;
  /** The entry for `[env.production]`'s `routes`. */
  production: string;
}

/** What `add website <name> --domain <host>` prints when the project's HTTP Workers are not routed on that host yet. */
export function workerRoutesNotice(website: Component, missing: readonly WorkerRoutesToAdd[]): string {
  return [
    `Website "${website.name}" calls the project's public Workers on its own host, ` +
      `where they are not routed yet. Add these routes by hand — each wrangler.toml is yours, so it was left untouched:`,
    ...missing.flatMap((m) => [`  ${m.file}`, `    [env.staging] routes:    ${m.staging}`, `    [env.production] routes: ${m.production}`]),
  ].join('\n');
}

/**
 * The routes the existing HTTP Workers lack once `added`, a website with a domain of its own, serves there. A Worker
 * whose `wrangler.toml` is gone, or already names the production route, is left out.
 */
async function workerRoutesToAdd(
  projectRoot: string,
  added: Component,
  componentsBefore: readonly Component[],
  projectDomain: string,
): Promise<WorkerRoutesToAdd[]> {
  if (added.type !== 'website' || added.domain === undefined) return [];
  const site = siteHosts([added], projectDomain).find((s) => s.host === added.domain);
  if (site === undefined) return [];
  const missing: WorkerRoutesToAdd[] = [];
  for (const worker of componentsBefore.filter(isHttpWorker)) {
    const prefix = apiPrefix(worker, componentsBefore);
    if (prefix === undefined) continue;
    const file = path.join(worker.path, 'wrangler.toml');
    const config = await readTextOrNull(path.join(projectRoot, file));
    const route = (host: string): string => `{ pattern = "${host}${prefix}/*", zone_name = "${site.zone}" }`;
    if (config === null || config.includes(`"${site.host}${prefix}/*"`)) continue;
    missing.push({ file, staging: route(site.stagingHost), production: route(site.host) });
  }
  return missing;
}

/**
 * Per-website generated files that become stale when a sole website moves
 * from `/` to `/<name>/`, relative to the website: `wrangler.toml` (static mode)
 * or `cloudflare.config.ts` (SSR mode). They are the user's, so `add` names them
 * and rewrites none. `public/_headers` is listed only while it survives the
 * transition, that is when it was edited by hand: an unedited one is deleted
 * (`removeUnchangedSoleWebsiteFiles`), since with several websites the build
 * writes the staging rule and the old file would be served as a public asset.
 */
export const WEBSITE_COMPONENT_BASE_STALE_AFTER_REBASE: readonly string[] = [
  'wrangler.toml',
  'cloudflare.config.ts',
  'public/_headers',
];

/**
 * The files of `WEBSITE_COMPONENT_BASE_STALE_AFTER_REBASE` that exist in each website `rebasedFiles` moved off the
 * root. The user owns them, so a missing one is dropped, never an error.
 */
function staleAfterRebase(
  projectRoot: string,
  componentsBefore: readonly Component[],
  rebasedFiles: readonly string[],
): string[] {
  return componentsBefore
    .filter((c) => c.type === 'website' && rebasedFiles.some((file) => file.startsWith(`${c.path}/`)))
    .flatMap((website) => WEBSITE_COMPONENT_BASE_STALE_AFTER_REBASE.map((relPath) => path.join(website.path, relPath)))
    .filter((relPath) => existsSync(path.join(projectRoot, relPath)));
}

/**
 * The e2e suite's `websites.ts`, when the added website has a domain of its own and the project's copy reads none: it
 * then looks for that website under `/<name>/`, not at its root. `add` never re-renders `e2e/`, so the file is named.
 */
async function staleWebsitesHelper(projectRoot: string, added: Component): Promise<string[]> {
  if (added.type !== 'website' || added.domain === undefined) return [];
  const relPath = 'e2e/helpers/websites.ts';
  const helper = await readTextOrNull(path.join(projectRoot, relPath));
  return helper === null || helper.includes('.domain') ? [] : [relPath];
}

/**
 * Re-render what the PRE-EXISTING websites and mobile apps list of the project's public backends, when `added` is one:
 * each website's dev proxy unless it was edited, and, when `added` owns a spec they call, each app's API clients.
 * Returns the files written, and the edited proxies left as they are.
 */
async function rewireApiCallers(
  projectRoot: string,
  added: Component,
  componentsBefore: readonly Component[],
  context: TemplateContext,
): Promise<{ rewiredFiles: string[]; keptDevProxies: string[] }> {
  const rewiredFiles: string[] = [];
  const keptDevProxies: string[] = [];
  if (!isBackend(added) || apiPrefix(added, context.components) === undefined) return { rewiredFiles, keptDevProxies };
  const ownsSpec = backendSpec(added, context.components).api !== undefined;
  for (const caller of componentsBefore) {
    const callerContext = {
      ...context,
      componentName: caller.name,
      componentPath: caller.path,
      componentDatabases: [],
      bindings: [],
    };
    if (caller.type === 'website') {
      const proxy = await rescaffoldUneditedDevProxy(projectRoot, caller, {
        context: callerContext,
        componentsBefore: [...componentsBefore],
      });
      if (proxy !== undefined) (proxy.rewritten ? rewiredFiles : keptDevProxies).push(proxy.file);
    } else if (caller.type === 'mobile' && ownsSpec) {
      rewiredFiles.push(
        ...(await rescaffoldComponentEtaFiles(projectRoot, caller, callerContext, MOBILE_API_CLIENTS_ETA)),
      );
    }
  }
  return { rewiredFiles, keptDevProxies };
}

/**
 * Re-render the base-dependent files of the PRE-EXISTING website a second
 * website on the project's domain moves off its root.
 *
 * A component is rendered against the graph as it stood when it was added —
 * `create` scaffolds through `addComponent` too, so this is not an `add`-only
 * concern. The first website is therefore always rendered as the project's
 * sole one (`base: '/'`, `outDir: 'dist/'`); without this the second website
 * gets `/admin` while the first silently keeps `/`, and the two disagree about
 * who owns the domain root.
 *
 * Scoped tightly on purpose:
 *
 *  - only on the **1 → 2** transition of the websites on the project's
 *    domain. At 2 → 3 the existing websites already carry their own prefix and
 *    re-rendering them would just overwrite user edits to produce identical
 *    bytes. A website with a `domain` of its own stays at its root, and adding
 *    one moves nothing (`websiteHost`).
 *  - only `WEBSITE_BASE_DEPENDENT_ETA`, not the component's whole `.eta` set.
 *    A full `rescaffoldComponentEta` here would also revert `package.json`,
 *    `index.astro` and `BaseLayout.astro` to template state.
 *
 * The rewritten files are returned so the CLI can name them: they are generated
 * files, but a project that has been alive long enough to gain a second
 * website may well have edited `astro.config.ts`, and an unannounced overwrite
 * is worse than a noisy one.
 *
 * The sibling's `dist/` is deleted for the same reason it is re-rendered — see
 * `discardStaleBuildOutput`.
 */
async function rebaseSiblingWebsites(
  projectRoot: string,
  added: Component,
  componentsBefore: readonly Component[],
  context: TemplateContext,
): Promise<{ rebasedFiles: string[]; removedBuildOutput: string[]; removedFiles: string[] }> {
  const nothingToDo = (): {
    rebasedFiles: string[];
    removedBuildOutput: string[];
    removedFiles: string[];
  } => ({
    rebasedFiles: [],
    removedBuildOutput: [],
    removedFiles: [],
  });
  if (added.type !== 'website') return nothingToDo();

  // The websites this add moves off the root: at most the one that was alone on the project's domain.
  const componentsAfter = [...componentsBefore, added];
  const movedWebsites = componentsBefore.filter(
    (c) =>
      c.type === 'website' &&
      websiteHost(c.name, componentsBefore, context.domain).atRoot &&
      !websiteHost(c.name, componentsAfter, context.domain).atRoot,
  );
  if (movedWebsites.length === 0) return nothingToDo();

  const rebasedFiles: string[] = [];
  const removedBuildOutput: string[] = [];
  const removedFiles: string[] = [];
  for (const sibling of movedWebsites) {
    const siblingContext = {
      ...context,
      componentName: sibling.name,
      componentPath: sibling.path,
      componentDatabases: [],
      bindings: [],
    };
    rebasedFiles.push(
      ...(await rescaffoldComponentEtaFiles(
        projectRoot,
        sibling,
        siblingContext,
        WEBSITE_BASE_DEPENDENT_ETA,
      )),
    );
    // The re-rendered `astro.config.ts` imports these; a website scaffolded before they
    // existed lacks them and would not build.
    rebasedFiles.push(
      ...(await writeMissingComponentFiles(projectRoot, sibling, WEBSITE_MULTI_SUPPORT_FILES)),
    );
    removedBuildOutput.push(...(await discardStaleBuildOutput(projectRoot, sibling)));
    removedFiles.push(
      ...(await removeUnchangedSoleWebsiteFiles(projectRoot, sibling, siblingContext)),
    );
  }
  return { rebasedFiles, removedBuildOutput, removedFiles };
}

/**
 * Delete a rebased website's build output, because moving `outDir` strands it.
 *
 * Astro cleans the `outDir` it is configured with and nothing else. After the
 * rebase that is `dist/<name>/`, so a `dist/` populated under the old root base
 * survives the next `pnpm build` intact: `dist/index.html`, `dist/_astro/`,
 * `dist/robots.txt`, `dist/sitemap-index.xml`, the favicons — a complete second
 * copy of the site sitting exactly where nothing is supposed to serve from once
 * the project has two websites.
 *
 * That is not cosmetic. Both wrangler templates point `[assets] directory` at
 * `dist`, so an assets-only deploy publishes the stale copy at `/`; `seo:check`
 * and `assert-page-weight-budgets` both walk every `.html` file under `dist`
 * and report on pages no URL resolves to.
 *
 * Deleting it is safe: `dist/` is generated output, gitignored by the website
 * template's own `gitignore`, and reproduced by `pnpm build` — which the CLI
 * notice already tells the user to run. `rm -rf` semantics (`force: true`) make
 * the common case, a project that has never been built, a no-op.
 */
async function discardStaleBuildOutput(
  projectRoot: string,
  sibling: Component,
): Promise<string[]> {
  const distRelPath = path.join(sibling.path, 'dist');
  const distPath = path.join(projectRoot, distRelPath);
  if (!existsSync(distPath)) return [];

  await rm(distPath, { recursive: true, force: true });
  return [distRelPath];
}

export interface AddDatabaseOptions {
  /** Override the project root (defaults to walking up from cwd) */
  projectRoot?: string;
  /** Skip the workflow render; `create` renders every workflow once, after its components. */
  skipWorkflowRender?: boolean;
  /** Skip the project check; `create` checks its finished tree once, at the end. */
  skipProjectCheck?: boolean;
}

export interface AddDatabaseResult {
  projectRoot: string;
  db: DatabaseResource;
  scaffoldedFiles: string[];
  /** Postgres: the postgres-migrate catalog entry written, when the project's was missing or admitted anything below the scaffold's floor. */
  catalogChange?: PostgresMigrateCatalogChange;
  /**
   * Every line this add wrote into the project's default catalog, postgres-migrate's included; the `add` CLI prints
   * each.
   */
  catalogChanges: CatalogChange[];
  /** A Postgres database: enrolled as a released `node` package, as `AddComponentResult.releaseDepsPending`. */
  releaseDepsPending: boolean;
}

/**
 * Scaffold a new DB resource:
 * 1. Find project root + read manifest
 * 2. Validate (no duplicate name for same type; one Postgres database per project)
 * 3. Scaffold DB directory + its first schema (`firstSchemaFor`)
 * 4. Update pnpm-workspace.yaml (package path; the dependency floors a D1 brings)
 * 5. Append DB resource to manifest
 */
export async function addDatabase(
  type: DatabaseType,
  name: string,
  options: AddDatabaseOptions = {},
): Promise<AddDatabaseResult> {
  assertDatabaseName(type, name);

  const projectRoot =
    options.projectRoot ?? (await findProjectRoot(process.cwd()));

  const manifest = await (options.skipProjectCheck ? readManifest : readCheckedManifest)(projectRoot);

  const duplicate = manifest.spec.databases.find(
    (db) => db.type === type && db.name === name,
  );
  if (duplicate) {
    throw new Error(
      `Database "${type}/${name}" already exists in the manifest (path: ${duplicate.path})`,
    );
  }
  assertOnePostgresDatabase([...manifest.spec.databases, { type, name }], 'add');

  const dbPath = resolveDatabasePath(type, name);

  if (existsSync(path.join(projectRoot, dbPath))) {
    throw new Error(
      `Database "${type}/${name}" already exists on disk at ${dbPath}`,
    );
  }

  const db: DatabaseResource = {
    type,
    name,
    path: dbPath,
    schemas: [firstSchemaFor(type, name)],
    ...journalFor(type),
  };
  const databasesAfterAdd = [...manifest.spec.databases, db];

  const context: TemplateContext = {
    projectName: manifest.name,
    org: manifest.spec.org,
    orgRepo: `${manifest.spec.org}/${manifest.name}`,
    domain: manifest.spec.domain,
    cloudflareTokenSecret: manifest.spec.cloudflareTokenSecret,
    dbName: name,
    dbPath,
    databases: databasesAfterAdd,
    components: manifest.spec.components,
    hasComponentType: componentTypesPresent(manifest.spec.components),
  };

  // Only a database that brings the dependency floors on its own reads or
  // writes `overrides` (gco-devkit#637), as `overridesFor` decides: today every
  // database (the ESLint minimatch floors, gco-devkit#1172). Refuse now, before the database's directory is on
  // disk: the overrides amendment below is the one workspace step that can
  // refuse on the project's own file.
  const bringsOverrides = overridesFor([], [db]).length > 0;
  if (bringsOverrides) {
    await assertDependencyOverridesWritable(
      projectRoot,
      manifest.spec.components,
      databasesAfterAdd,
    );
  }

  // An existing workflow file without its marks is refused before the database's directory is on disk.
  if (!options.skipWorkflowRender) await assertWorkflowsWritable(projectRoot, context);
  const catalogPlan = await checkedCatalogPlan(projectRoot, [
    ...(await databaseCatalogNames(db, context)),
    ...(db.type === 'postgres' ? [POSTGRES_MIGRATE] : []),
  ]);

  const { files } = await scaffoldDatabaseResource(projectRoot, db, context);

  await updateWorkspaceForDatabase(projectRoot, db);
  // Such an add inserts any floor the project lacks; a no-op once present.
  if (bringsOverrides) {
    await ensureDependencyOverrides(projectRoot, manifest.spec.components, databasesAfterAdd);
  }
  await updateComposeForDatabase(projectRoot, db);
  await applyCatalogPlan(projectRoot, catalogPlan);
  if (db.type === 'postgres') {
    // Its release publishes the migration image; a D1 package is never released.
    await updateReleasePlease(projectRoot, db);
    await updateReleasePleaseManifest(projectRoot, db);
  }
  // Its CI caller (`d1-<name>-ci.yml`, `postgres-<name>-ci.yml`), and the release workflow's
  // D1 migrations or the platforms for a Postgres migration image.
  if (!options.skipWorkflowRender) await renderWorkflows(projectRoot, context);

  // Cross-cutting hooks (no-op for databases today; seam exists for future enrollment).
  await afterAdd(projectRoot, 'database', null);

  await appendDatabase(projectRoot, manifest, db);

  return {
    projectRoot,
    db,
    scaffoldedFiles: files,
    releaseDepsPending: db.type === 'postgres' && releasesAsNodePackage(db),
    ...withPostgresMigrateChange(catalogPlan.changes),
  };
}

export interface AddSchemaOptions {
  /** Override the project root (defaults to walking up from cwd) */
  projectRoot?: string;
  /** The database's type: required when a D1 and a Postgres database share `dbName`. */
  type?: DatabaseType;
}

export interface AddSchemaResult {
  projectRoot: string;
  db: DatabaseResource;
  schemaName: string;
  scaffoldedFiles: string[];
  /**
   * Postgres: `tables.ts` could not take the new schema's line, so it is stale
   * until `postgres-migrate generate` runs.
   */
  tablesStale: boolean;
  /** Postgres: the postgres-migrate catalog entry written, when the project's was missing or admitted anything below the scaffold's floor. */
  catalogChange?: PostgresMigrateCatalogChange;
  /** Every line this add wrote into the project's default catalog; the `add` CLI prints each. */
  catalogChanges: CatalogChange[];
}

/** The migration image's entrypoint from postgres-migrate 3.0.0 to 3.1.x; the caller passes `--schemas`. */
const MIGRATION_IMAGE_ENTRYPOINT = 'ENTRYPOINT ["postgres-migrate", "up"]';

/** The path the migration image reads its goose version from, since create-gco-app 7.1.0 (postgres-migrate 3.1.0). */
const MIGRATION_IMAGE_GOOSE_PIN = '@galanov-and-co/postgres-migrate/goose-version';

/** The current template's entrypoint: the Go migration program, under its session lock; the caller passes `--schemas`. */
const GO_MIGRATION_IMAGE_ENTRYPOINT = 'ENTRYPOINT ["migrate", "up"]';

/** Where the current template builds the Go migration program from: the source the installed postgres-migrate publishes. */
const GO_MIGRATION_IMAGE_SOURCE = '@galanov-and-co/postgres-migrate/go';

/**
 * Refuse to change a Postgres database whose migration image predates the
 * scaffold's catalog floor, before that catalog is raised:
 * - an image without `ENTRYPOINT ["postgres-migrate", "up"]` predates
 *   `--schemas`: it runs `db:migrate:local` from a CMD, so it would never
 *   migrate a new schema;
 * - an image that never reads the installed postgres-migrate's `goose-version`
 *   builds a fixed goose, which postgres-migrate refuses from 3.1.0 when it
 *   differs from its pin, so raising the catalog to the scaffold's floor would
 *   leave an image that cannot migrate at all.
 * The current template's image, `ENTRYPOINT ["migrate", "up"]` built from the
 * installed postgres-migrate's `go/`, passes: it takes `--schemas` and runs the
 * goose that release's program requires.
 * `then` names the change refused (`add the schema`), which the message tells
 * the owner to retry. `addDatabase` never meets an existing Postgres image: a
 * project has one Postgres database.
 */
async function assertMigrationImageIsCurrent(
  projectRoot: string,
  db: Pick<DatabaseResource, 'name' | 'path'>,
  then: string,
): Promise<void> {
  const dbName = db.name;
  const dockerfile = path.join(db.path, 'Dockerfile');
  let content: string;
  try {
    content = await readFile(path.join(projectRoot, dockerfile), 'utf-8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw err;
  }
  const hasEntrypoint = (entrypoint: string): boolean => content.split('\n').some((line) => line.trim() === entrypoint);
  if (hasEntrypoint(GO_MIGRATION_IMAGE_ENTRYPOINT) && content.includes(GO_MIGRATION_IMAGE_SOURCE)) return;
  const bring =
    `Bring the Dockerfile to the current template and @galanov-and-co/postgres-migrate to ${POSTGRES_MIGRATE_NEEDED} ` +
    `or later, then ${then}.`;
  if (!hasEntrypoint(MIGRATION_IMAGE_ENTRYPOINT)) {
    throw new Error(
      `Database "${dbName}"'s migration image (${dockerfile}) has no \`${MIGRATION_IMAGE_ENTRYPOINT}\`, so it ` +
        `cannot migrate a schema it is not told about. ${bring}`,
    );
  }
  if (!content.includes(MIGRATION_IMAGE_GOOSE_PIN)) {
    throw new Error(
      `Database "${dbName}"'s migration image (${dockerfile}) never reads ${MIGRATION_IMAGE_GOOSE_PIN}, so it ` +
        `builds a goose that postgres-migrate ${POSTGRES_MIGRATE_NEEDED}, the release the templates need, refuses. ` +
        bring,
    );
  }
}

/**
 * Add a new schema directory to an existing DB resource:
 * 1. Find project root + read manifest
 * 2. Validate DB exists; validate schema not already present
 * 3. Scaffold schema directory
 * 4. For D1: add wrangler.toml binding, and render the workflows, whose release migrates each schema. For Postgres: refuse `public`,
 *    names Postgres reserves and a migration image without `--schemas`, add the schema to `tables.ts`, and re-emit the
 *    dev stack's schema services so the next `up` creates and migrates it
 * 5. Append schema name to DB in manifest
 */
export async function addSchema(
  dbName: string,
  schemaName: string,
  options: AddSchemaOptions = {},
): Promise<AddSchemaResult> {
  const projectRoot =
    options.projectRoot ?? (await findProjectRoot(process.cwd()));

  const manifest = await readCheckedManifest(projectRoot);

  const named = manifest.spec.databases.filter((d) => d.name === dbName);
  if (named.length === 0) {
    throw new Error(
      `Database "${dbName}" not found in manifest. Run "add database <type> ${dbName}" first.`,
    );
  }
  if (options.type === undefined && named.length > 1) {
    throw new Error(
      `Database name "${dbName}" is both a ${named.map((d) => d.type).join(' and a ')} database: ` +
        `name one with --type ${named.map((d) => d.type).join(' or --type ')}.`,
    );
  }
  const db = options.type === undefined ? named[0]! : named.find((d) => d.type === options.type);
  if (!db) {
    throw new Error(
      `No ${options.type!} database "${dbName}" in the manifest: "${dbName}" is ${named.map((d) => d.type).join(' and ')}.`,
    );
  }

  if (db.schemas.includes(schemaName)) {
    throw new Error(
      `Schema "${schemaName}" already exists in database "${dbName}".`,
    );
  }

  if (db.type === 'postgres') {
    assertPostgresSchemaName(schemaName, dbName, db.schemas);
    await assertMigrationImageIsCurrent(projectRoot, db, 'add the schema');
  }

  const schemaPath = path.join(db.path, schemaName);
  if (existsSync(path.join(projectRoot, schemaPath))) {
    throw new Error(
      `Schema "${schemaName}" already exists on disk at ${schemaPath}`,
    );
  }

  const context: TemplateContext = {
    projectName: manifest.name,
    org: manifest.spec.org,
    orgRepo: `${manifest.spec.org}/${manifest.name}`,
    domain: manifest.spec.domain,
    cloudflareTokenSecret: manifest.spec.cloudflareTokenSecret,
    dbName,
    dbPath: db.path,
    schemaName,
    databases: manifest.spec.databases.map((d) => (d === db ? { ...db, schemas: [...db.schemas, schemaName] } : d)),
    components: manifest.spec.components,
    hasComponentType: componentTypesPresent(manifest.spec.components),
  };

  // The Postgres templates below need postgres-migrate 3.2.0; a catalog that admits anything below it is raised first,
  // or refused before any write when it admits nothing from 2.0.0 on.
  const catalogPlan = await checkedCatalogPlan(projectRoot, db.type === 'postgres' ? [POSTGRES_MIGRATE] : []);
  await applyCatalogPlan(projectRoot, catalogPlan);
  const scaffoldedFiles = await scaffoldSchemaDirectory(projectRoot, db, schemaName, context);

  let tablesStale = false;
  if (db.type === 'd1') {
    const wranglerPath = path.join(projectRoot, db.path, 'wrangler.toml');
    await addD1SchemaBinding(wranglerPath, schemaName, dbName);
    await renderWorkflows(projectRoot, context);
  } else {
    const tablesPath = path.join(projectRoot, db.path, POSTGRES_TABLES_FILE);
    const current = existsSync(tablesPath) ? await readFile(tablesPath, 'utf-8') : undefined;
    const updated = current === undefined ? undefined : addSchemaToTablesTs(current, db.schemas, schemaName);
    if (updated === undefined) {
      tablesStale = true;
    } else {
      await writeFile(tablesPath, updated, 'utf-8');
      scaffoldedFiles.push(path.join(db.path, POSTGRES_TABLES_FILE));
    }
    await updateComposeForSchemas(projectRoot, { ...db, schemas: [...db.schemas, schemaName] });
  }

  // Cross-cutting hooks (no-op for schemas today; seam exists for future enrollment).
  await afterAdd(projectRoot, 'schema', null);

  await appendSchemaToDatabase(projectRoot, manifest, db, schemaName);

  return {
    projectRoot,
    db,
    schemaName,
    scaffoldedFiles,
    tablesStale,
    ...withPostgresMigrateChange(catalogPlan.changes),
  };
}

export interface AddBindingOptions {
  /** Override the project root (defaults to walking up from cwd) */
  projectRoot?: string;
}

export interface AddBindingResult {
  projectRoot: string;
  component: Component;
  /** The database bound, for a `d1` binding or a Go service's Postgres one; none for a cross-script binding. */
  db?: DatabaseResource;
  /** What was bound, as the CLI prints it: `d1/audit`, `durable-object/tenant Tenant`, `worker/api`. */
  bound: string;
  /** A go component bound to Postgres: the postgres-migrate catalog entry written, when the project's admitted anything below the scaffold's floor. */
  catalogChange?: PostgresMigrateCatalogChange;
  /**
   * Every line this add wrote into the project's default catalog, postgres-migrate's included; the `add` CLI prints
   * each.
   */
  catalogChanges: CatalogChange[];
}

/**
 * What `add binding` binds: a worker names its binding's kind and target (`d1 audit`); a Go service
 * names its Postgres database alone (`core`).
 */
export interface BindingTarget {
  kind?: string;
  to: string;
  /** A `durable-object` binding's class: `add binding api durable-object tenant Tenant`. */
  class?: string;
}

/** Every form `add binding` takes, one per kind and one for a Go service. */
export const ADD_BINDING_USAGE =
  'add binding <worker> d1 <dbName> | add binding <worker> durable-object <host> <Class> | ' +
  'add binding <worker> worker <httpWorker> | add binding <goService> <postgresDbName>';

/** `a d1, a durable-object or a worker`. */
function kindList(): string {
  const kinds = BINDING_KIND_NAMES.map((k) => `a ${k}`);
  return `${kinds.slice(0, -1).join(', ')} or ${kinds.at(-1)!}`;
}

/** The render context of `component` among `components`, for a project read from its manifest. */
function componentRenderContext(
  manifest: { name: string; spec: Omit<GcoSpec, 'components'> },
  component: Component,
  components: Component[],
): TemplateContext {
  return {
    projectName: manifest.name,
    org: manifest.spec.org,
    orgRepo: `${manifest.spec.org}/${manifest.name}`,
    domain: manifest.spec.domain,
    cloudflareTokenSecret: manifest.spec.cloudflareTokenSecret,
    componentName: component.name,
    componentPath: component.path,
    components,
    databases: manifest.spec.databases,
    componentDatabases: resolveComponentDatabases(component, manifest.spec.databases),
    bindings: typedBindings(component),
    i18n: takesI18n(component),
    ...roleContext(component),
    hasComponentType: componentTypesPresent(components),
  };
}

/** Refuse a target whose shape does not fit the component: a worker names a kind, a Go service does not. */
function assertBindingTargetShape(component: Component, target: BindingTarget): void {
  if (component.type === 'worker') {
    if (target.kind === undefined && (BINDING_KIND_NAMES as readonly string[]).includes(target.to)) {
      throw new Error(`add binding ${component.name} ${target.to} names no target. Usage: ${ADD_BINDING_USAGE}`);
    }
    if (target.kind === undefined) {
      throw new Error(
        `A worker's binding names its kind: run \`create-gco-app add binding ${component.name} d1 ${target.to}\`.`,
      );
    }
    if (!(BINDING_KIND_NAMES as readonly string[]).includes(target.kind)) {
      throw new Error(`A worker binds ${kindList()}, not a ${target.kind}.`);
    }
    const role = workerRole(component);
    if (!BINDING_KINDS[target.kind as Binding['kind']].roles.includes(role)) {
      throw new Error(`A worker of role ${role} cannot bind a ${target.kind}: "${component.name}" is one.`);
    }
    if (target.kind === 'durable-object' && target.class === undefined) {
      throw new Error(
        `A durable-object binding names its class: run \`create-gco-app add binding ${component.name} durable-object ${target.to} <Class>\`.`,
      );
    }
    if (target.kind !== 'durable-object' && target.class !== undefined) {
      throw new Error(`A ${target.kind} binding names no class: run \`create-gco-app add binding ${component.name} ${target.kind} ${target.to}\`.`);
    }
    return;
  }
  if (target.kind !== undefined) {
    throw new Error(
      `A ${component.type} component binds a database by name alone: run ` +
        `\`create-gco-app add binding ${component.name} ${target.to}\`.`,
    );
  }
}

/**
 * Bind a worker to a D1 database (`add binding <worker> d1 <db>`), or a Go service to its Postgres
 * database (`add binding <go> <db>`).
 *
 * For a worker it writes only generated parts: `.gco.spec.json`, the worker's generated file,
 * its `wrangler.toml` bindings region (keeping each hand-filled id), its `package.json` entries by
 * key, `compose.yaml`'s worker service and D1 migration chain by key, and the workflow files'
 * generated parts. A missing or unclosed region, or an existing workflow file without its marks, is
 * refused, naming the file, before anything is written. A Go service's templates are re-rendered.
 */
export async function addBinding(
  componentName: string,
  target: BindingTarget,
  options: AddBindingOptions = {},
): Promise<AddBindingResult> {
  const projectRoot =
    options.projectRoot ?? (await findProjectRoot(process.cwd()));

  const manifest = await readCheckedManifest(projectRoot);
  const dbName = target.to;

  const component = manifest.spec.components.find((c) => c.name === componentName);
  if (!component) {
    throw new Error(`Component "${componentName}" not found in manifest.`);
  }

  const dbType = bindableDbType(component.type);
  if (!dbType) {
    throw new Error(
      `Component type "${component.type}" cannot bind databases.`,
    );
  }
  assertBindingTargetShape(component, target);
  if (component.type === 'worker' && target.kind !== 'd1') {
    const binding: Binding = {
      kind: target.kind as Binding['kind'],
      to: target.to,
      ...(target.class === undefined ? {} : { class: target.class }),
    };
    return addCrossScriptBinding(projectRoot, manifest, component, binding);
  }

  const db =
    findBoundDatabase(component.type, manifest.spec.databases, dbName) ??
    manifest.spec.databases.find((d) => d.name === dbName);
  if (!db) {
    throw new Error(`Database "${dbName}" not found in manifest.`);
  }

  if (db.type !== dbType) {
    throw new Error(
      `Component "${component.type}/${component.name}" can only bind databases of type "${dbType}"; "${dbName}" is "${db.type}".`,
    );
  }

  const existing = boundDatabaseNames(component);
  if (existing.includes(dbName)) {
    throw new Error(
      `Component "${component.type}/${component.name}" is already bound to "${dbName}".`,
    );
  }

  // Before the binding is written: the re-rendered Makefile reads goose-version from this database's package.
  const gooseVersionDatabases = goGooseVersionDatabases(component.type, [db]);
  await assertGooseVersionReadable(projectRoot, gooseVersionDatabases, 'bind it');

  const updatedBindings = [...existing, dbName];
  const updatedComponent = withBoundDatabases(component, updatedBindings);
  const allComponents = manifest.spec.components.map((c) =>
    c.name === updatedComponent.name ? updatedComponent : c,
  );
  const previousContext = componentRenderContext(manifest, component, manifest.spec.components);
  const rerenderContext = componentRenderContext(manifest, updatedComponent, allComponents);

  // Every refusal before the first write: the worker's region, then every workflow file's marks.
  const workerDir = path.join(projectRoot, component.path);
  const workerFiles =
    component.type === 'worker'
      ? await planWorkerBindingFiles({ workerDir, previous: previousContext, next: rerenderContext }, component.path)
      : undefined;
  await assertWorkflowsWritable(projectRoot, rerenderContext);
  const catalogPlan = await checkedCatalogPlan(projectRoot, [
    ...(workerFiles ? plannedPackageNames(workerFiles) : []),
    ...(gooseVersionDatabases.length > 0 ? [POSTGRES_MIGRATE] : []),
  ]);

  const updatedManifest = await updateComponentBindings(
    projectRoot,
    manifest,
    component.name,
    updatedBindings,
  );

  // Re-run compose for the component so go-side DB env reflects the binding.
  // This is NOT a no-op on the worker side: a worker's D1 migration chain
  // (`worker-d1-migrate-<worker>-<db>` + `worker-d1-ready-<worker>`) is derived
  // from its bindings, so binding a D1 is what creates that chain.
  await updateComposeForComponent(
    projectRoot,
    updatedComponent,
    updatedManifest.spec.databases,
    updatedManifest.spec.components,
  );

  if (workerFiles) {
    await writeWorkerBindingFiles(workerDir, workerFiles);
  } else {
    // A Go service's templates (its Makefile and config) iterate its bound databases.
    await rescaffoldComponentEta(projectRoot, updatedComponent, rerenderContext);
  }
  await applyCatalogPlan(projectRoot, catalogPlan);
  // A worker's CI paths and the deploy default follow its bound D1s; a go service's CI runs on
  // its bound Postgres packages too.
  await renderWorkflows(projectRoot, rerenderContext);

  return {
    projectRoot,
    component: updatedComponent,
    db,
    bound: `${db.type}/${db.name}`,
    ...withPostgresMigrateChange(catalogPlan.changes),
  };
}

/**
 * The lines a caller's image needs to run its hosts, each with what the refusal names: every worker's manifest before
 * the install, so the host's dependencies are installed, and the dev stage's copy of the whole `edge/` tree, with or
 * without its `--chown`.
 */
const HOST_RUNNING_LINES: readonly { readonly line: RegExp; readonly copies: string }[] = [
  { line: /^COPY\s+--parents\s+edge\/workers\/\*\/package\.json\s+\.\/\s*$/m, copies: 'edge/workers/*/package.json' },
  { line: /^COPY\s+(?:--chown=\S+\s+)?edge\/\s+\.\/edge\/\s*$/m, copies: 'edge/' },
];

/**
 * A caller's compose service runs each bound host from the caller's image, so the image needs the host's directory
 * and its installed dependencies: a worker Dockerfile made before that holds and installs only its own, and
 * `wrangler dev` would exit.
 */
async function assertDockerfileCopiesEdge(projectRoot: string, component: Component): Promise<void> {
  const dockerfile = `${component.path}/Dockerfile`;
  const file = path.join(projectRoot, dockerfile);
  const content = existsSync(file) ? await readFile(file, 'utf-8') : '';
  const missing = HOST_RUNNING_LINES.filter(({ line }) => !line.test(content)).map(({ copies }) => copies);
  if (missing.length === 0) return;
  throw new Error(
    `Cannot bind worker "${component.name}" to a host's class: ${dockerfile} does not copy ${missing.join(' or ')}, ` +
      `so its container cannot run the host. Update it as "A worker that binds a host's class copies edge/" says: ` +
      `${UPGRADE_HOWTO_URL}#a-worker-that-binds-a-hosts-class-copies-edge`,
  );
}

/**
 * Bind a worker to a host's Durable Object class (`add binding api durable-object tenant Tenant`) or to an HTTP worker
 * through a service binding (`add binding gateway worker api`). It writes only generated parts: `.gco.spec.json`,
 * the worker's generated file, its `wrangler.toml` bindings region, its `package.json` entries by key, and the
 * workflow files' generated parts; and, for a Durable Object binding, the worker's compose service, which runs each
 * host it binds a class on. A missing host or class, a worker of the wrong role, the worker itself and a second binding
 * under one env name are refused before anything is written.
 */
async function addCrossScriptBinding(
  projectRoot: string,
  manifest: ProjectManifest,
  component: Component,
  binding: Binding,
): Promise<AddBindingResult> {
  const bound = `${binding.kind}/${binding.to}${binding.class === undefined ? '' : ` ${binding.class}`}`;
  const problem = crossScriptProblem(component, binding, manifest.spec.components);
  if (problem !== undefined) {
    throw new Error(`Cannot bind worker "${component.name}" to ${bound}: the binding ${problem}.`);
  }
  if (binding.kind === 'durable-object') await assertDockerfileCopiesEdge(projectRoot, component);
  const envName = bindingEnvName(binding);
  const clash = typedBindings(component).find((b) => bindingEnvName(b) === envName);
  if (clash !== undefined) {
    const same = clash.kind === binding.kind && clash.to === binding.to && clash.class === binding.class;
    throw new Error(
      same
        ? `Component "worker/${component.name}" is already bound to ${bound}.`
        : `Component "worker/${component.name}" already binds ${envName} (${clash.kind} "${clash.to}"): ` +
            `${bound} would take the same env name.`,
    );
  }

  const updatedComponent = withBinding(component, binding);
  const allComponents = manifest.spec.components.map((c) => (c.name === updatedComponent.name ? updatedComponent : c));
  const previousContext = componentRenderContext(manifest, component, manifest.spec.components);
  const rerenderContext = componentRenderContext(manifest, updatedComponent, allComponents);

  // Every refusal before the first write: the worker's region, then every workflow file's marks.
  const workerDir = path.join(projectRoot, component.path);
  const workerFiles = await planWorkerBindingFiles(
    { workerDir, previous: previousContext, next: rerenderContext },
    component.path,
  );
  await assertWorkflowsWritable(projectRoot, rerenderContext);
  const catalogPlan = await checkedCatalogPlan(projectRoot, plannedPackageNames(workerFiles));

  const updatedManifest = await replaceComponent(projectRoot, manifest, updatedComponent);
  // A caller of a host runs it in its own container: its service takes the host's config and a watch on its src.
  // A service binding runs nothing there, so the service stays as the product left it.
  if (binding.kind === 'durable-object') {
    await updateComposeForComponent(
      projectRoot,
      updatedComponent,
      updatedManifest.spec.databases,
      updatedManifest.spec.components,
    );
  }
  await writeWorkerBindingFiles(workerDir, workerFiles);
  await applyCatalogPlan(projectRoot, catalogPlan);
  await renderWorkflows(projectRoot, rerenderContext);

  return { projectRoot, component: updatedComponent, bound, ...withPostgresMigrateChange(catalogPlan.changes) };
}

export interface AddI18nOptions {
  /** Override the project root (defaults to walking up from cwd) */
  projectRoot?: string;
  /** Skip `gco-i18n sync` (a caller that syncs once afterwards) */
  skipI18nSync?: boolean;
}

export interface AddI18nResult {
  projectRoot: string;
  /** The worker as the manifest now records it. */
  component: Component;
  /** False when the worker had the i18n part already: nothing was written. */
  changed: boolean;
  /** Each file the part ships in place of the worker's that was kept because the product changed it, from the root. */
  kept: string[];
  /** Every line this add wrote into the project's default catalog; the `add` CLI prints each. */
  catalogChanges: CatalogChange[];
}

/** What `add i18n` tells the user: what it gave the worker, or that the worker had the part already. */
export function addI18nNotice(result: AddI18nResult): string {
  const { component, projectRoot } = result;
  return result.changed
    ? [
        `Gave worker/${component.name} the i18n part in ${projectRoot}; run \`pnpm install\` for its packages.`,
        ...result.kept.map(
          (file) =>
            `Kept ${file}, which you changed, in place of the part's own: it must do what the part's does, or the ` +
            "part's tests fail.",
        ),
      ].join('\n')
    : `worker/${component.name} already has the i18n part: nothing changed. If the sync that gave it the part ` +
        `failed, run \`pnpm i18n:sync\` in ${component.path}.`;
}

/**
 * Give a worker the i18n part (`add i18n <worker>`), as `add worker <name> --i18n` renders it.
 *
 * It writes only the part's own files and generated parts: the generated file, `package.json`'s entries by key,
 * `wrangler.toml`'s `I18N_MODE` and `assets` keys by key outside the bindings region (`setI18nWranglerKeys`), and
 * `"i18n": true` in `.gco.spec.json`; then it runs `gco-i18n sync`. A file it cannot edit is refused, naming it,
 * before anything is written. A file only the part has that the worker holds already is kept. It fills in a partial
 * part: on a worker with the flag or a piece of the part, a file the part ships in place of the worker's is kept only
 * where the product changed it from the worker's render, and `package.json` gains only the part's entries it lacks;
 * `wrangler.toml`'s `I18N_MODE` values are still set back to the part's. A worker with the flag and every piece
 * `checkProject` reads is left as it is. It reads no worker's i18n part in the project check: another worker's
 * mismatch is that worker's own `add i18n` to fix.
 */
export async function addI18n(workerName: string, options: AddI18nOptions = {}): Promise<AddI18nResult> {
  const projectRoot = options.projectRoot ?? (await findProjectRoot(process.cwd()));
  const manifest = await readCheckedManifest(projectRoot, { fillingI18n: true });

  const component = manifest.spec.components.find((c) => c.name === workerName);
  if (!component) {
    throw new Error(`Component "${workerName}" not found in manifest.`);
  }
  if (component.type !== 'worker') {
    throw new Error(
      `add i18n gives a worker the i18n part, and "${component.type}/${component.name}" is not a worker: only a ` +
        'worker takes it.',
    );
  }
  const pieces = await i18nPartPieces(projectRoot, component);
  if (takesI18n(component) && pieces.every((piece) => piece.present)) {
    return { projectRoot, component, changed: false, kept: [], catalogChanges: [] };
  }
  // A worker with the flag or a piece of the part is filled in: what the product changed stays its own.
  const filling = takesI18n(component) || pieces.some((piece) => piece.present);
  requireMaxTierShape(manifest.spec.i18n, path.join(projectRoot, '.gco.spec.json'));

  // The worker as it renders without the part: what `package.json` merges against, flag or not.
  const plain: Component = { ...component };
  delete plain.i18n;
  const updatedComponent = withI18n(plain);
  const plainComponents = manifest.spec.components.map((c) => (c.name === component.name ? plain : c));
  const allComponents = manifest.spec.components.map((c) => (c.name === component.name ? updatedComponent : c));
  const workerDir = path.join(projectRoot, component.path);
  const { files, kept } = await planWorkerI18nFiles(
    {
      workerDir,
      previous: componentRenderContext(manifest, plain, plainComponents),
      next: componentRenderContext(manifest, updatedComponent, allComponents),
    },
    component,
    filling,
  );

  const catalogPlan = await checkedCatalogPlan(projectRoot, plannedPackageNames(files));
  const syncs = !(options.skipI18nSync ?? false);
  const i18nTool = syncs ? await projectI18nTool(projectRoot) : undefined;

  // No preflight before the writes: they change this worker's own rows (its `package.json` gains the part's packages),
  // so the project as it stands can fail a row the writes fix. A refusal in the sync undoes the writes before it
  // instead, as `addComponent`'s does (gco-devkit#1385).
  const write = async (): Promise<void> => {
    await writeWorkerBindingFiles(workerDir, files);
    await applyCatalogPlan(projectRoot, catalogPlan);
    await recordComponentI18n(projectRoot, manifest, component.name);
    if (i18nTool !== undefined) syncProduct(projectRoot, i18nTool);
  };
  await (syncs ? withRollback(projectRoot, write) : write());

  return {
    projectRoot,
    component: updatedComponent,
    changed: true,
    kept: kept.map((file) => path.posix.join(component.path, file)),
    catalogChanges: catalogPlan.changes,
  };
}

export interface AddDurableObjectOptions {
  /** Override the project root (defaults to walking up from cwd) */
  projectRoot?: string;
  /** The class to add (`--class`); without it, a new host takes its own name's class and an existing one none. */
  className?: string;
}

export interface AddDurableObjectResult {
  projectRoot: string;
  host: Component;
  /** Whether this run created the host. */
  created: boolean;
  /** The class this run added to the host's "classes", if any. */
  addedClass?: string;
  /** Every file written, relative to the project root. */
  writtenFiles: string[];
  /** The added class's module when one was already on disk: kept as it is, and now the class's module. */
  keptFiles: string[];
  /** Every line this run wrote into the project's default catalog; the `add` CLI prints each. */
  catalogChanges: CatalogChange[];
  /** A new host: enrolled as a released `node` package, as `AddComponentResult.releaseDepsPending`. False otherwise. */
  releaseDepsPending: boolean;
}

/**
 * `add durable-object <host> [--class <Class>]`: create the host if it is missing, with the class `--class` names or,
 * without it, the class of its own name (`tenant` → `Tenant`). On an existing host, add the class `--class` names to
 * its "classes", writing its module when the host lacks one; then rewrite the generated file, the classes module and
 * the wrangler region from "classes", and nothing else. Without `--class`, an existing host is only re-rendered, so a
 * class removed from "classes" leaves those three; its module stays, as every class module does.
 */
export async function addDurableObject(
  hostName: string,
  options: AddDurableObjectOptions = {},
): Promise<AddDurableObjectResult> {
  const projectRoot = options.projectRoot ?? (await findProjectRoot(process.cwd()));
  const { className } = options;
  if (className !== undefined) {
    const problem = classNameProblem(className);
    if (problem !== undefined) throw new Error(`add durable-object ${hostName} --class ${className}: ${problem}.`);
  }

  const unchecked = await readManifest(projectRoot);
  const existing = unchecked.spec.components.find((c) => c.name === hostName);
  if (existing === undefined) {
    const classes = [className ?? hostClassName(hostName)];
    const problem = classNameProblem(classes[0]!);
    if (problem !== undefined) {
      throw new Error(`add durable-object ${hostName}: its class would be ${problem}; name one with --class.`);
    }
    const result = await addComponent('worker', hostName, { projectRoot, classes });
    return {
      projectRoot,
      host: result.component,
      created: true,
      ...(className === undefined ? {} : { addedClass: className }),
      writtenFiles: result.scaffoldedFiles,
      keptFiles: [],
      catalogChanges: result.catalogChanges,
      releaseDepsPending: result.releaseDepsPending,
    };
  }
  if (!isHost(existing)) {
    throw new Error(
      `Component "${existing.type}/${hostName}" is not a host of Durable Object classes` +
        (existing.type === 'worker' ? ': it is an HTTP worker.' : '.') +
        ' Name a host, or a name no component has to create one.',
    );
  }

  const manifest = await readCheckedManifest(projectRoot, { renderingHost: hostName });
  const host = manifest.spec.components.find((c) => c.name === hostName)!;
  const classes = [...(host.classes ?? [])];
  const adding = className !== undefined && !classes.includes(className);
  if (adding) {
    const stem = classModuleStem(className);
    const clash = classes.find((c) => classModuleStem(c) === stem);
    if (clash !== undefined) {
      throw new Error(
        `add durable-object ${hostName} --class ${className}: class "${clash}" already lives in ${classModuleFile(clash)}, ` +
          'the module this class would take. Pick another name.',
      );
    }
    classes.push(className);
  }
  const updated = withHostClasses(host, classes);
  const components = manifest.spec.components.map((c) => (c.name === hostName ? updated : c));
  const context = componentRenderContext(manifest, updated, components);

  // Every refusal before the first write: the host's region, then the catalog.
  const hostDir = path.join(projectRoot, host.path);
  const files = await planWorkerGeneratedFiles(hostDir, host.path, context);
  const modules = adding ? await planClassModules(hostDir, [className], context) : new Map<string, string>();
  const catalogPlan = await checkedCatalogPlan(projectRoot, []);

  if (adding) await recordHostClasses(projectRoot, manifest, hostName, classes);
  await writeWorkerBindingFiles(hostDir, new Map([...modules, ...files]));
  await applyCatalogPlan(projectRoot, catalogPlan);
  return {
    projectRoot,
    host: updated,
    created: false,
    ...(adding ? { addedClass: className } : {}),
    writtenFiles: [...modules.keys(), ...files.keys()].map((rel) => path.join(host.path, rel)),
    keptFiles: adding && !writesClassModule(modules, className) ? [path.join(host.path, classModuleFile(className))] : [],
    catalogChanges: catalogPlan.changes,
    releaseDepsPending: false,
  };
}
