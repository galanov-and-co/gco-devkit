import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { Component } from '../engine/template.js';
import { withBoundDatabases } from './bindings.js';
import { SPEC_FILENAME } from './find.js';
import type { DatabaseResource, ProjectManifest } from './read.js';

/**
 * Write the spec to `<projectRoot>/.gco.spec.json`.
 */
async function writeManifest(
  projectRoot: string,
  manifest: ProjectManifest,
): Promise<void> {
  const specPath = path.join(projectRoot, SPEC_FILENAME);

  // Re-emit the FIXED spec shape. `name` MUST be included here (first), or every
  // manifest rewrite would silently strip the project's identity field.
  // `i18n` MUST be included for the same reason: it is the single source of
  // truth for the project's languages, and a key this destructure does not name is
  // destroyed on the next `gco add` with no error and no diff to notice. A spec
  // without the block stays without it (`JSON.stringify` drops `undefined`).
  // So with `cloudflareTokenSecret`.
  const { org, domain, i18n, cloudflareTokenSecret, components, databases } = manifest.spec;
  const spec = { name: manifest.name, org, domain, i18n, cloudflareTokenSecret, components, databases };

  await writeFile(specPath, JSON.stringify(spec, null, 2) + '\n', 'utf-8');
}

/**
 * Append a component entry to the manifest's component list and write it back.
 */
export async function appendComponent(
  projectRoot: string,
  manifest: ProjectManifest,
  component: Component,
): Promise<ProjectManifest> {
  const updated: ProjectManifest = {
    ...manifest,
    spec: {
      ...manifest.spec,
      components: [...manifest.spec.components, component],
    },
  };

  await writeManifest(projectRoot, updated);
  return updated;
}

/**
 * Append a database entry to the manifest's databases list and write it back.
 */
export async function appendDatabase(
  projectRoot: string,
  manifest: ProjectManifest,
  db: DatabaseResource,
): Promise<ProjectManifest> {
  const updated: ProjectManifest = {
    ...manifest,
    spec: {
      ...manifest.spec,
      databases: [...manifest.spec.databases, db],
    },
  };

  await writeManifest(projectRoot, updated);
  return updated;
}

/**
 * Replace the databases a component binds, in the shape its type records them, and write the manifest back.
 * Throws if no component with the given name exists.
 */
export async function updateComponentBindings(
  projectRoot: string,
  manifest: ProjectManifest,
  componentName: string,
  databases: string[],
): Promise<ProjectManifest> {
  if (!manifest.spec.components.some((c) => c.name === componentName)) {
    throw new Error(`No component named "${componentName}" found in the manifest.`);
  }

  const components = manifest.spec.components.map((c) =>
    c.name === componentName ? withBoundDatabases(c, databases) : c,
  );

  const updated: ProjectManifest = {
    ...manifest,
    spec: { ...manifest.spec, components },
  };

  await writeManifest(projectRoot, updated);
  return updated;
}

/** Replace the component of `component`'s name with `component`, and write the manifest back. */
export async function replaceComponent(
  projectRoot: string,
  manifest: ProjectManifest,
  component: Component,
): Promise<ProjectManifest> {
  if (!manifest.spec.components.some((c) => c.name === component.name)) {
    throw new Error(`No component named "${component.name}" found in the manifest.`);
  }
  const components = manifest.spec.components.map((c) => (c.name === component.name ? component : c));
  const updated: ProjectManifest = { ...manifest, spec: { ...manifest.spec, components } };
  await writeManifest(projectRoot, updated);
  return updated;
}

/** `component` recording `"i18n": true`, written after its `path`, where `create --i18n` writes it. */
export function withI18n(component: Component): Component {
  const { type, name, path: componentPath, ...rest } = component;
  return { type, name, path: componentPath, i18n: true, ...rest };
}

/** A website recording its own `domain`, written after its `path` (`websiteHost`). */
export function withWebsiteDomain(component: Component, domain: string): Component {
  const { type, name, path: componentPath, ...rest } = component;
  return { type, name, path: componentPath, domain, ...rest };
}

/** Where a new backend serves: an API area, or nowhere public. */
export interface BackendAddress {
  area?: string;
  internal?: true;
}

/** A backend recording its `area` or `"internal": true`, written after its `path` (`apiPrefix`). */
export function withAddress(component: Component, { area, internal }: BackendAddress): Component {
  const { type, name, path: componentPath, ...rest } = component;
  return {
    type,
    name,
    path: componentPath,
    ...(area === undefined ? {} : { area }),
    ...(internal === undefined ? {} : { internal }),
    ...rest,
  };
}

/** `component` as a host of `classes`: `"role": "durable-object"` and its class names. */
export function withHostClasses(component: Component, classes: readonly string[]): Component {
  // A key `component` already has keeps its place, so a re-run writes no key-order diff; a missing one is appended.
  return { ...component, role: 'durable-object', classes: [...classes] };
}

/**
 * Record `classes` on the host named `hostName` and write the manifest back.
 * Throws if no component with the given name exists.
 */
export async function recordHostClasses(
  projectRoot: string,
  manifest: ProjectManifest,
  hostName: string,
  classes: readonly string[],
): Promise<ProjectManifest> {
  if (!manifest.spec.components.some((c) => c.name === hostName)) {
    throw new Error(`No component named "${hostName}" found in the manifest.`);
  }
  const components = manifest.spec.components.map((c) => (c.name === hostName ? withHostClasses(c, classes) : c));
  const updated: ProjectManifest = { ...manifest, spec: { ...manifest.spec, components } };
  await writeManifest(projectRoot, updated);
  return updated;
}

/**
 * Record `"i18n": true` on the component named `componentName` and write the manifest back.
 * Throws if no component with the given name exists.
 */
export async function recordComponentI18n(
  projectRoot: string,
  manifest: ProjectManifest,
  componentName: string,
): Promise<ProjectManifest> {
  if (!manifest.spec.components.some((c) => c.name === componentName)) {
    throw new Error(`No component named "${componentName}" found in the manifest.`);
  }
  const components = manifest.spec.components.map((c) => (c.name === componentName ? withI18n(c) : c));
  const updated: ProjectManifest = { ...manifest, spec: { ...manifest.spec, components } };
  await writeManifest(projectRoot, updated);
  return updated;
}

/**
 * Append a schema name to an existing database entry and write it back.
 * The entry is matched by type and name, since a D1 and a Postgres database may share a name.
 * Throws if no database of that type and name exists.
 */
export async function appendSchemaToDatabase(
  projectRoot: string,
  manifest: ProjectManifest,
  target: Pick<DatabaseResource, 'type' | 'name'>,
  schemaName: string,
): Promise<ProjectManifest> {
  const isTarget = (db: DatabaseResource): boolean => db.type === target.type && db.name === target.name;
  if (!manifest.spec.databases.some(isTarget)) {
    throw new Error(`No ${target.type} database named "${target.name}" found in the manifest.`);
  }
  const databases = manifest.spec.databases.map((db) =>
    isTarget(db) ? { ...db, schemas: [...db.schemas, schemaName] } : db,
  );

  const updated: ProjectManifest = {
    ...manifest,
    spec: { ...manifest.spec, databases },
  };

  await writeManifest(projectRoot, updated);
  return updated;
}
