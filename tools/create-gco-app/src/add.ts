import path from 'node:path';
import { existsSync } from 'node:fs';
import { findProjectRoot } from './manifest/find.js';
import { readManifest } from './manifest/read.js';
import { appendComponent, appendDatabase, appendSchemaToDatabase } from './manifest/write.js';
import { scaffoldComponent } from './scaffold/component.js';
import { scaffoldDatabaseResource, scaffoldSchemaDirectory } from './scaffold/database.js';
import { updateWorkspace, updateWorkspaceForDatabase } from './scaffold/project-files/workspace.js';
import { updateCompose, updateComposeForDatabase } from './scaffold/project-files/compose.js';
import { addD1SchemaBinding } from './scaffold/project-files/wrangler.js';
import {
  updateReleasePlease,
  updateReleasePleaseManifest,
} from './scaffold/project-files/release-please.js';
import { updateLefthook } from './scaffold/project-files/lefthook.js';
import { renderWorkflows } from './scaffold/project-files/workflows.js';
import type { Component, TemplateContext } from './engine/template.js';
import type { DatabaseResource, DatabaseType } from './manifest/read.js';

export type ComponentType = Component['type'];

/**
 * Resolve the filesystem path for a component given its type and name.
 *
 * | Type     | Name          | Path                       |
 * |----------|---------------|----------------------------|
 * | frontend | main          | frontend/main              |
 * | worker   | notifications | edge/workers/notifications |
 * | go       | payments      | server/payments            |
 */
export function resolveComponentPath(type: ComponentType, name: string): string {
  switch (type) {
    case 'frontend':
      return `frontend/${name}`;
    case 'worker':
      return `edge/workers/${name}`;
    case 'go':
      return `server/${name}`;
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
}

export interface AddComponentResult {
  projectRoot: string;
  component: Component;
  scaffoldedFiles: string[];
  workflowFiles: string[];
}

/**
 * Orchestrate the full `add component` flow:
 * 1. Find project root
 * 2. Read manifest
 * 3. Validate (no duplicate type+name)
 * 4. Resolve component path
 * 5. Scaffold component directory from templates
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
  const manifest = await readManifest(projectRoot);

  // 3. Validate — no duplicate type+name
  const duplicate = manifest.spec.components.find(
    (c) => c.type === type && c.name === name,
  );
  if (duplicate) {
    throw new Error(
      `Component "${type}/${name}" already exists in the manifest (path: ${duplicate.path})`,
    );
  }

  // 4. Resolve component path
  const componentPath = resolveComponentPath(type, name);

  if (existsSync(path.join(projectRoot, componentPath))) {
    throw new Error(
      `Component "${type}/${name}" already exists on disk at ${componentPath}`,
    );
  }

  const component: Component = { type, name, path: componentPath };

  // Build template context
  const allComponentsAfterAdd = [...manifest.spec.components, component];

  const hasComponentType = {
    frontend: allComponentsAfterAdd.some((c) => c.type === 'frontend'),
    worker: allComponentsAfterAdd.some((c) => c.type === 'worker'),
    go: allComponentsAfterAdd.some((c) => c.type === 'go'),
  };

  const context: TemplateContext = {
    projectName: manifest.name,
    org: manifest.spec.org,
    orgRepo: `${manifest.spec.org}/${manifest.name}`,
    domain: manifest.spec.domain,
    componentName: name,
    componentPath,
    components: allComponentsAfterAdd,
    databases: manifest.spec.databases,
    hasComponentType,
  };

  // 5. Scaffold component directory
  const { componentFiles } = await scaffoldComponent(
    projectRoot,
    component,
    context,
  );

  // 6. Update config files
  await updateWorkspace(projectRoot, component);
  await updateCompose(projectRoot, component);
  await updateReleasePlease(projectRoot, component);
  await updateReleasePleaseManifest(projectRoot, component);

  const hadWorkerOrGoBefore = manifest.spec.components.some(
    (c) => c.type === 'worker' || c.type === 'go',
  );
  await updateLefthook(projectRoot, component, {
    hadWorkerOrGoBefore,
    hasComponentType,
  });

  const workflowFiles = options.skipWorkflowRender
    ? []
    : await renderWorkflows(projectRoot, context);

  // 7. Append component to manifest
  await appendComponent(projectRoot, manifest, component);

  return {
    projectRoot,
    component,
    scaffoldedFiles: componentFiles,
    workflowFiles,
  };
}

export interface AddDatabaseOptions {
  /** Override the project root (defaults to walking up from cwd) */
  projectRoot?: string;
}

export interface AddDatabaseResult {
  projectRoot: string;
  db: DatabaseResource;
  scaffoldedFiles: string[];
}

/**
 * Scaffold a new DB resource:
 * 1. Find project root + read manifest
 * 2. Validate (no duplicate name for same type)
 * 3. Scaffold DB directory + initial public schema
 * 4. Update pnpm-workspace.yaml
 * 5. Append DB resource to manifest
 */
export async function addDatabase(
  type: DatabaseType,
  name: string,
  options: AddDatabaseOptions = {},
): Promise<AddDatabaseResult> {
  const projectRoot =
    options.projectRoot ?? (await findProjectRoot(process.cwd()));

  const manifest = await readManifest(projectRoot);

  const duplicate = manifest.spec.databases.find(
    (db) => db.type === type && db.name === name,
  );
  if (duplicate) {
    throw new Error(
      `Database "${type}/${name}" already exists in the manifest (path: ${duplicate.path})`,
    );
  }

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
    schemas: ['public'],
  };

  const context: TemplateContext = {
    projectName: manifest.name,
    org: manifest.spec.org,
    orgRepo: `${manifest.spec.org}/${manifest.name}`,
    domain: manifest.spec.domain,
    dbName: name,
    dbPath,
    databases: [...manifest.spec.databases, db],
    components: manifest.spec.components,
    hasComponentType: {
      frontend: manifest.spec.components.some((c) => c.type === 'frontend'),
      worker: manifest.spec.components.some((c) => c.type === 'worker'),
      go: manifest.spec.components.some((c) => c.type === 'go'),
    },
  };

  const { files } = await scaffoldDatabaseResource(projectRoot, db, context);

  await updateWorkspaceForDatabase(projectRoot, db);
  await updateComposeForDatabase(projectRoot, db);

  await appendDatabase(projectRoot, manifest, db);

  return { projectRoot, db, scaffoldedFiles: files };
}

export interface AddSchemaOptions {
  /** Override the project root (defaults to walking up from cwd) */
  projectRoot?: string;
}

export interface AddSchemaResult {
  projectRoot: string;
  db: DatabaseResource;
  schemaName: string;
  scaffoldedFiles: string[];
}

/**
 * Add a new schema directory to an existing DB resource:
 * 1. Find project root + read manifest
 * 2. Validate DB exists; validate schema not already present
 * 3. Scaffold schema directory
 * 4. For D1: add wrangler.toml binding
 * 5. Append schema name to DB in manifest
 */
export async function addSchema(
  dbName: string,
  schemaName: string,
  options: AddSchemaOptions = {},
): Promise<AddSchemaResult> {
  const projectRoot =
    options.projectRoot ?? (await findProjectRoot(process.cwd()));

  const manifest = await readManifest(projectRoot);

  const db = manifest.spec.databases.find((d) => d.name === dbName);
  if (!db) {
    throw new Error(
      `Database "${dbName}" not found in manifest. Run "add database <type> ${dbName}" first.`,
    );
  }

  if (db.schemas.includes(schemaName)) {
    throw new Error(
      `Schema "${schemaName}" already exists in database "${dbName}".`,
    );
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
    dbName,
    dbPath: db.path,
    schemaName,
    databases: manifest.spec.databases,
    components: manifest.spec.components,
    hasComponentType: {
      frontend: manifest.spec.components.some((c) => c.type === 'frontend'),
      worker: manifest.spec.components.some((c) => c.type === 'worker'),
      go: manifest.spec.components.some((c) => c.type === 'go'),
    },
  };

  const scaffoldedFiles = await scaffoldSchemaDirectory(projectRoot, db, schemaName, context);

  if (db.type === 'd1') {
    const wranglerPath = path.join(projectRoot, db.path, 'wrangler.toml');
    await addD1SchemaBinding(wranglerPath, schemaName, dbName);
  }

  await appendSchemaToDatabase(projectRoot, manifest, dbName, schemaName);

  return { projectRoot, db, schemaName, scaffoldedFiles };
}
