/**
 * The default-catalog names in the `package.json` files an `add` writes or edits, read before it writes them, so its
 * catalog check (`planCatalog`) runs before anything is written. A component's or database's `package.json` counts
 * every name it holds as the add leaves it, and a website's also those its mode switch adds later; the root and
 * `packages/openapi` files count only the entries the add writes (`rootCatalogNames`). Named catalogs (`catalog:expo`,
 * `catalog:mobile`) keep their own rules and are not read here.
 */
import { existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { componentTypesPresent, renderTemplate } from '../engine/template.js';
import type { Component, TemplateContext } from '../engine/template.js';
import type { DatabaseResource } from '../manifest/read.js';
import { componentParts, componentTemplateFiles } from './layers.js';
import { TEMPLATES_DIR } from './templates-dir.js';

const SECTIONS = [
  'dependencies',
  'devDependencies',
  'peerDependencies',
  'optionalDependencies',
] as const;

/** The default-catalog names the `package.json` text `pkg` holds; a section that is not an object adds none. */
export function writtenCatalogNames(pkg: string): string[] {
  const parsed = JSON.parse(pkg) as Record<string, unknown>;
  const names = new Set<string>();
  for (const section of SECTIONS) {
    const value = parsed[section];
    if (value === null || typeof value !== 'object' || Array.isArray(value)) continue;
    for (const [name, spec] of Object.entries(value)) if (spec === 'catalog:') names.add(name);
  }
  return [...names];
}

/** The names every `package.json` under `dir` holds. For a tree before its first install: `node_modules` is not skipped. */
export async function manifestCatalogNames(dir: string): Promise<string[]> {
  const files = (await readdir(dir, { recursive: true })).filter((file) => path.basename(file) === 'package.json');
  const manifests = await Promise.all(files.map((file) => readFile(path.join(dir, file), 'utf-8')));
  return [...new Set(manifests.flatMap(writtenCatalogNames))];
}

/** A website's list of the packages `pnpm mode:ssr` and `pnpm mode:static` install, which the switch reads too. */
const MODE_PACKAGES = 'scripts/mode-packages.json';

/**
 * The names a new component's `package.json` holds, and those its own scripts write into it later: a website's mode
 * switch installs each of `MODE_PACKAGES` as `catalog:`. None for a component type that writes neither (go).
 */
export async function componentCatalogNames(
  component: Component,
  context: TemplateContext,
): Promise<string[]> {
  const files = await componentTemplateFiles(component.type, componentParts(component));
  const template = files.get('package.json.eta');
  const modePackages = files.get(MODE_PACKAGES);
  const switched =
    modePackages === undefined
      ? {}
      : (JSON.parse(await readFile(modePackages, 'utf-8')) as Record<string, string[]>);
  return [
    ...(template === undefined ? [] : writtenCatalogNames(await renderTemplate(template, context))),
    ...Object.values(switched).flat(),
  ];
}

/** The names a new database's `package.json` holds. */
export async function databaseCatalogNames(
  db: Pick<DatabaseResource, 'type'>,
  context: TemplateContext,
): Promise<string[]> {
  const template = path.join(TEMPLATES_DIR, 'databases', db.type, 'package.json.eta');
  return existsSync(template)
    ? writtenCatalogNames(await renderTemplate(template, context))
    : [];
}

/**
 * What `updateRootPackageJson` writes for a worker or a Go service, beside the `issues` entry it writes for every
 * add.
 */
const ROOT_OPENAPI_ENTRIES = ['@galanov-and-co/openapi-toolkit', 'orval'];
const ROOT_ISSUES_ENTRY = '@galanov-and-co/issues';

/**
 * The root tools that read or generate from what an `add` writes, whether or not it writes an entry for them:
 * gco-doctor reads every add, gco-i18n every worker (below its floor it localizes one without `"i18n": true`), and
 * `openapi-codegen` generates every Go service. `planCatalog` checks each only where the project's catalog holds it.
 */
export function rootToolNames(component?: Pick<Component, 'type'>): string[] {
  return [
    '@galanov-and-co/gco-doctor',
    ...(component?.type === 'worker' ? ['@galanov-and-co/i18n-cli'] : []),
    ...(component?.type === 'go' ? ['@galanov-and-co/openapi-toolkit'] : []),
  ];
}

/**
 * The names an `add` of `component` writes at the project root: the root `package.json` entries
 * `updateRootPackageJson` adds where they are absent, and, while the project after the add holds an HTTP worker or a Go
 * service and has no `packages/openapi/config.yaml`, the whole `packages/openapi/package.json` `renderOpenapiPackage` writes.
 */
export async function rootCatalogNames(
  projectRoot: string,
  component: Pick<Component, 'type' | 'role'>,
  context: TemplateContext,
): Promise<string[]> {
  const present = componentTypesPresent([component]);
  const openapi = present.worker || present.go;
  const rootFile = path.join(projectRoot, 'package.json');
  const rootDevDependencies = existsSync(rootFile)
    ? ((
        JSON.parse(await readFile(rootFile, 'utf-8')) as {
          devDependencies?: Record<string, unknown>;
        }
      ).devDependencies ?? {})
    : {};
  const names = [...(openapi ? ROOT_OPENAPI_ENTRIES : []), ROOT_ISSUES_ENTRY].filter(
    (name) => rootDevDependencies[name] === undefined,
  );
  const openapiPackage = (context.hasComponentType?.worker ?? false) || (context.hasComponentType?.go ?? false);
  if (openapiPackage && !existsSync(path.join(projectRoot, 'packages', 'openapi', 'config.yaml'))) {
    const template = path.join(TEMPLATES_DIR, 'root', 'packages', 'openapi', 'package.json.eta');
    names.push(...writtenCatalogNames(await renderTemplate(template, context)));
  }
  return names;
}
