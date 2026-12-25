/**
 * `packages/openapi/` — the shared OpenAPI spec package.
 *
 * `packages/openapi` is a static root package (like `e2e/`): it is emitted
 * whenever the project gains an OpenAPI *consumer* — a worker (orval codegen)
 * or a go service (oapi-codegen). `createProject()` renders it inline in
 * `scaffoldRoot()`; the incremental `add` path needs the SAME package emitted
 * the moment the first worker/go is added, otherwise the `openapi-ci.yml`
 * workflow and the `openapi-codegen-check` lefthook hook (both already emitted
 * on the first worker/go) reference a package whose files do not exist.
 *
 * This module is the single, create/add-shared renderer for that package so
 * the two entry points cannot drift.
 */

import { mkdir, readdir, readFile, writeFile, copyFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isMap, isSeq, parseDocument, type Document, type YAMLMap, type YAMLSeq } from 'yaml';
import { apiOwners, apiPrefix, backendSpec, isBackend } from '../../engine/api-prefix.js';
import { renderTemplate } from '../../engine/template.js';
import type { Component, TemplateContext } from '../../engine/template.js';
import { updateWorkspacePackage } from './workspace.js';
import { templateDestPath } from '../template-path.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const _candidateDeep = path.resolve(__dirname, '../../../templates');
const TEMPLATES_DIR = existsSync(_candidateDeep)
  ? _candidateDeep
  : path.resolve(__dirname, '../../templates');

/** Project-relative directory of the OpenAPI spec package. */
export const OPENAPI_PACKAGE_DIR = 'packages/openapi';

/** Recursively collect template-relative file paths under a directory. */
async function collectFiles(dir: string): Promise<string[]> {
  const results: string[] = [];
  async function walk(current: string, rel: string): Promise<void> {
    let entries;
    try {
      entries = await readdir(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const entryRel = rel ? `${rel}/${entry.name}` : entry.name;
      const entryAbs = path.join(current, entry.name);
      if (entry.isDirectory()) {
        await walk(entryAbs, entryRel);
      } else {
        results.push(entryRel);
      }
    }
  }
  await walk(dir, '');
  return results.sort();
}

/**
 * The component-graph manifest, the one file here that depends on the component list: `@galanov-and-co/openapi-toolkit`
 * reads which component owns which spec, at which prefix, and which components call it. Its presence says the package
 * is rendered; a spec alone does not, since a project may write one before its component.
 */
const CONFIG_YAML_REL = 'config.yaml';

/** The order `config.yaml` lists components in: those that serve an API, then those that call one. */
const CONFIG_ORDER: readonly Component['type'][] = ['go', 'worker', 'website', 'mobile'];

/** `component`'s name in `config.yaml`, scoped by type. */
function configName(component: Pick<Component, 'type' | 'name'>): string {
  return `${component.type}-${component.name}`;
}

/**
 * The entry `config.yaml` gains for `component`: its API when it owns a spec, or the APIs it calls, by the names
 * `nameOf` gives them there.
 */
function configEntry(
  component: Component,
  components: readonly Component[],
  nameOf: (component: Component) => string,
): Record<string, unknown> {
  const entry = { name: configName(component), path: component.path };
  if (isBackend(component)) {
    const { api } = backendSpec(component, components);
    return api === undefined ? entry : { ...entry, api: { openapi: api, prefix: apiPrefix(component, components) } };
  }
  const calls = apiOwners(components).map(nameOf);
  if (calls.length === 0) return entry;
  return { ...entry, ...(component.type === 'mobile' ? { clientMode: 'react-query' } : {}), calls };
}

/** Name `api` in the `calls` of a website or a mobile app. */
function addCall(doc: Document, entry: YAMLMap, type: Component['type'], api: string): void {
  const calls = entry.get('calls');
  if (!isSeq(calls)) {
    if (type === 'mobile' && !entry.has('clientMode')) entry.set('clientMode', 'react-query');
    entry.set('calls', doc.createNode([api]));
    return;
  }
  if (calls.toJSON().includes(api)) return;
  calls.add(doc.createNode(api));
  // Prettier breaks a long flow list its own way; a block list has one form.
  calls.flow = false;
}

/** How `config.yaml` gains an API. */
export interface OpenapiConfigOptions {
  /** Name it in every website's `calls`. */
  everyApi?: boolean;
}

/**
 * `configYaml` with an entry for each of `components` it lacks, and each API this adds named in the `calls` of the
 * mobile apps it has already. A website gets the first Go API and the first Worker's alone, and none once the project
 * removed its `calls`; with `everyApi` it gets each. An entry is a component's when it holds its path, whatever the
 * project named it, or its name. Nothing else changes: the project's own edits stay.
 */
export function withComponentEntries(
  configYaml: string,
  components: readonly Component[],
  { everyApi = false }: OpenapiConfigOptions = {},
): string {
  const doc = parseDocument(configYaml);
  const list = doc.get('components');
  if (doc.errors.length > 0 || !isSeq(list)) {
    throw new Error(`Cannot read ${OPENAPI_PACKAGE_DIR}/${CONFIG_YAML_REL}: it needs a "components" list.`);
  }
  const entries = list as YAMLSeq<YAMLMap>;
  const rank = (type: Component['type']): number => CONFIG_ORDER.indexOf(type);
  const isOf = (entry: YAMLMap, c: Component): boolean => entry.get('path') === c.path || entry.get('name') === configName(c);
  const entryOf = (c: Component): YAMLMap | undefined => entries.items.find((e) => isMap(e) && isOf(e, c));
  const typeOf = (entry: YAMLMap): Component['type'] | undefined => components.find((c) => isOf(entry, c))?.type;
  const nameOf = (c: Component): string => {
    const name = entryOf(c)?.get('name');
    return typeof name === 'string' ? name : configName(c);
  };

  const listed = components.filter((c) => c.type !== 'worker' || isBackend(c));
  const missing = listed.filter((c) => entryOf(c) === undefined);
  if (missing.length === 0) return configYaml;
  const newApis = apiOwners(missing.filter((c) => backendSpec(c, components).api !== undefined));
  const typesWithApi = new Set(entries.items.filter((e) => isMap(e) && e.has('api')).map(typeOf));
  // A website gets its `calls` with the project's first API, so one without them beside an API has had them removed.
  const websiteGets = (website: YAMLMap, api: Component): boolean => {
    if (everyApi) return true;
    const calls = website.get('calls');
    return !typesWithApi.has(api.type) && (isSeq(calls) ? calls.items.length > 0 : typesWithApi.size === 0);
  };
  for (const entry of entries.items) {
    const type = typeOf(entry);
    if (type !== 'website' && type !== 'mobile') continue;
    for (const api of newApis) {
      // A mobile app's own files import every API's client.
      if (type === 'mobile' || websiteGets(entry, api)) addCall(doc, entry, type, configName(api));
    }
  }
  for (const component of missing) {
    // Past the last entry of its own type or an earlier one.
    const at = entries.items.reduce((end, e, i) => {
      const type = typeOf(e);
      return type !== undefined && rank(type) <= rank(component.type) ? i + 1 : end;
    }, 0);
    entries.items.splice(at, 0, doc.createNode(configEntry(component, components, nameOf)) as YAMLMap);
  }
  entries.flow = false;
  return doc.toString({ lineWidth: 0, flowCollectionPadding: false });
}

/**
 * Render `templates/root/packages/openapi/**` into `<projectRoot>/packages/openapi/` unless the package is there, and
 * register it in `pnpm-workspace.yaml`; then give `config.yaml` the entries it lacks (`withComponentEntries`). A file
 * already there is kept.
 *
 * Returns the project-relative paths written: `config.yaml`, and on the first call the rest of the package.
 */
export async function renderOpenapiPackage(
  projectRoot: string,
  context: TemplateContext,
  options: OpenapiConfigOptions = {},
): Promise<string[]> {
  const destDir = path.join(projectRoot, OPENAPI_PACKAGE_DIR);
  const configPath = path.join(destDir, CONFIG_YAML_REL);
  const alreadyRendered = existsSync(configPath);

  const templateDir = path.join(
    TEMPLATES_DIR,
    'root',
    'packages',
    'openapi',
  );
  const written: string[] = [];
  for (const relPath of alreadyRendered ? [] : await collectFiles(templateDir)) {
    if (path.basename(relPath) === '.gitkeep') continue;
    const destRelPath = templateDestPath(relPath);
    const srcPath = path.join(templateDir, relPath);
    const destPath = path.join(destDir, destRelPath);
    if (existsSync(destPath)) continue;
    await mkdir(path.dirname(destPath), { recursive: true });
    if (relPath.endsWith('.eta')) {
      const rendered = await renderTemplate(srcPath, context);
      await writeFile(destPath, rendered, 'utf-8');
    } else {
      await copyFile(srcPath, destPath);
    }
    written.push(path.join(OPENAPI_PACKAGE_DIR, destRelPath));
  }

  const config = await readFile(configPath, 'utf-8');
  const next = withComponentEntries(config, context.components, options);
  if (next !== config) await writeFile(configPath, next, 'utf-8');
  if (alreadyRendered) written.push(path.join(OPENAPI_PACKAGE_DIR, CONFIG_YAML_REL));

  // Join the pnpm workspace so `pnpm --filter @packages/openapi …` and the
  // `openapi:*` scripts resolve — mirrors the create-path workspace seed.
  // `updateWorkspacePackage` is idempotent so subsequent worker/go adds are
  // safe no-ops.
  await updateWorkspacePackage(projectRoot, OPENAPI_PACKAGE_DIR);

  return written;
}
