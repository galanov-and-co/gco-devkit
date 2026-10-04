import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { Eta } from 'eta';
import { getDependencySources } from '../dependencies/sources.js';
import type { TemplateDependencies } from '../dependencies/sources.js';
import type { DatabaseResource, I18nConfig } from '../manifest/read.js';
import { resolveFormatJsLocaleData } from '../i18n/formatjs-locale-data.js';
import type { FormatJsLocaleData } from '../i18n/formatjs-locale-data.js';
import { userFacingLocales } from '../i18n/pseudo-locale.js';
import { workerPrefix } from './worker-names.js';

/** A single project component (frontend, worker, go). */
export interface Component {
  /** Short identifier, e.g. "api", "main", "notifications" */
  name: string;
  /** Component type */
  type: 'frontend' | 'worker' | 'go' | 'mobile';
  /** Workspace-relative path, e.g. "edge/workers/api" */
  path: string;
  /**
   * Database names this component binds to. Workers bind D1 names;
   * go services bind postgres names. Empty/missing means unbound.
   */
  databases?: string[];
}

/** Context passed to every template render. */
export interface TemplateContext {
  projectName: string;
  org: string;
  orgRepo: string;
  domain: string;
  /**
   * The project's locale declaration, straight from `.gco.spec.json`.
   *
   * REQUIRED, unlike the rest of the optional context: templates derive Astro's
   * locale list, Expo's `supportedLocales`, and the catalog filenames from it,
   * and Eta stringifies a missing leaf as `undefined` instead of throwing. Every
   * context-construction site must supply it, and `tsc` is what enforces that.
   */
  i18n: I18nConfig;
  /** Package-specific static locale-data imports for the mobile root layout. */
  formatJsLocaleData?: FormatJsLocaleData;
  /**
   * `i18n.locales` minus any pseudo-locale — the USER-FACING view
   * `portfolio/rules/i18n.md` §1 makes every reader-, crawler- and OS-visible surface
   * derive from.
   *
   * SUPPLIED BY `renderTemplate`, not by a context-construction site. Every
   * `.eta` render gets it, computed from that render's own `i18n.locales`, so it
   * cannot fall out of step with the declaration it narrows and no caller can
   * forget it. It is optional on the interface for exactly that reason —
   * callers must NOT set it.
   *
   * Which templates take this view and which take the full `it.i18n.locales` is
   * a PER-ARGUMENT decision, not a per-file one: `BaseLayout.astro.eta` passes
   * a locale list twice with opposite requirements, and the language switcher
   * takes the narrow list on the home page and the full one in
   * `LocaleSwitcher.svelte`. See `templates/components/frontend/src/i18n/locales.ts.eta`.
   */
  userFacingLocales?: readonly string[];
  /**
   * Locale-scoped rendering: the single locale a per-locale fan-out template is
   * being emitted for (`messages/__locale__.json` → one file per declared
   * locale). Undefined for every other render.
   */
  locale?: string;
  componentName?: string;
  componentPath?: string;
  workflowFileName?: string;
  /**
   * The project's component graph as of THIS render.
   *
   * REQUIRED for the same reason `i18n` is: templates branch on it — the Astro
   * `base` and `outDir` follow `components.filter(type === 'frontend').length`
   * — and Eta stringifies a missing leaf as `undefined` rather than throwing, so
   * an omitted graph silently selects the multi-frontend branch. A project with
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
  /** DB-scoped rendering: the database name (e.g. "main") */
  dbName?: string;
  /** DB-scoped rendering: workspace-relative path to the DB directory */
  dbPath?: string;
  /** Schema-scoped rendering: the schema name (e.g. "public", "users") */
  schemaName?: string;
  dependencies?: TemplateDependencies;
  hasComponentType?: Partial<{
    frontend: boolean;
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
    const isMobileRootLayout = templatePath.endsWith(
      path.join('components', 'mobile', 'src', 'app', '_layout.tsx.eta'),
    );
    const rendered = eta.renderString(source, {
      ...context,
      dependencies,
      // Computed here, unconditionally, and AFTER the spread so a caller cannot
      // supply a stale narrowing. Every `.eta` template can reach
      // `it.userFacingLocales`; whether it should is decided per argument.
      userFacingLocales: userFacingLocales(context.i18n.locales),
      // The project part of every Cloudflare Worker name (`./worker-names.ts`).
      workerPrefix: workerPrefix(context.projectName),
      ...(isMobileRootLayout
        ? { formatJsLocaleData: resolveFormatJsLocaleData(context.i18n.locales) }
        : {}),
    });
    return rendered;
  }

  return source;
}
