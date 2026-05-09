import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { Eta } from 'eta';
import { getDependencySources } from '../dependencies/sources.js';
import type { TemplateDependencies } from '../dependencies/sources.js';

/** A single project component (frontend, worker, backend, d1). */
export interface Component {
  /** Short identifier, e.g. "api", "main", "notifications" */
  name: string;
  /** Component type */
  type: 'frontend' | 'worker' | 'backend' | 'd1';
  /** Workspace-relative path, e.g. "cloudflare/workers/api" */
  path: string;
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
  components?: Component[];
  dependencies?: TemplateDependencies;
  hasComponentType?: Partial<{
    frontend: boolean;
    worker: boolean;
    backend: boolean;
    d1: boolean;
    e2e: boolean;
  }>;
}

/**
 * Discriminated union types for root vs. component render contexts.
 * These are available for Phase 3+ callers — `renderTemplate` still accepts
 * the base `TemplateContext` for backward compatibility.
 */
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
 */
export async function renderTemplate(
  templatePath: string,
  context: TemplateContext,
): Promise<string> {
  const source = await readFile(templatePath, 'utf-8');

  if (path.extname(templatePath) === '.eta') {
    const dependencies = context.dependencies ?? (await getDependencySources());
    const rendered = eta.renderString(source, { ...context, dependencies });
    return rendered;
  }

  return source;
}
