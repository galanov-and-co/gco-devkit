import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { Component } from '../engine/template.js';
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
  const { org, domain, i18n, components, databases } = manifest.spec;
  const spec = { name: manifest.name, org, domain, i18n, components, databases };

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
 * Replace a component's `databases` binding list and write the manifest back.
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

  const components = manifest.spec.components.map((c) => {
    if (c.name !== componentName) return c;
    return { ...c, databases };
  });

  const updated: ProjectManifest = {
    ...manifest,
    spec: { ...manifest.spec, components },
  };

  await writeManifest(projectRoot, updated);
  return updated;
}

/**
 * Append a schema name to an existing database entry and write it back.
 * Throws if no database with the given name exists.
 */
export async function appendSchemaToDatabase(
  projectRoot: string,
  manifest: ProjectManifest,
  dbName: string,
  schemaName: string,
): Promise<ProjectManifest> {
  const databases = manifest.spec.databases.map((db) => {
    if (db.name !== dbName) return db;
    return { ...db, schemas: [...db.schemas, schemaName] };
  });

  if (!manifest.spec.databases.some((db) => db.name === dbName)) {
    throw new Error(`No database named "${dbName}" found in the manifest.`);
  }

  const updated: ProjectManifest = {
    ...manifest,
    spec: { ...manifest.spec, databases },
  };

  await writeManifest(projectRoot, updated);
  return updated;
}
