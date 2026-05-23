import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { existsSync } from 'node:fs';
import * as yaml from 'yaml';
import type { Component } from '../../engine/template.js';
import type { DatabaseResource } from '../../manifest/read.js';

async function readOrCreateWorkspaceDoc(wsPath: string): Promise<yaml.Document> {
  if (existsSync(wsPath)) {
    const content = await readFile(wsPath, 'utf-8');
    return yaml.parseDocument(content);
  }
  return yaml.parseDocument('packages: []\n');
}

async function appendWorkspacePackage(wsPath: string, packagePath: string): Promise<void> {
  const doc = await readOrCreateWorkspaceDoc(wsPath);

  let packages = doc.get('packages');
  if (!packages || !(packages instanceof yaml.YAMLSeq)) {
    doc.set('packages', new yaml.YAMLSeq());
    packages = doc.get('packages');
  }

  const packageSeq = packages as yaml.YAMLSeq;
  const existing = packageSeq.items.map((item) =>
    item instanceof yaml.Scalar ? String(item.value) : String(item),
  );

  if (!existing.includes(packagePath)) {
    packageSeq.add(new yaml.Scalar(packagePath));
  }

  await writeFile(wsPath, doc.toString(), 'utf-8');
}

/**
 * Append an arbitrary workspace package path to `pnpm-workspace.yaml` if not
 * already present. Used for static root packages (`packages/openapi`) that are
 * neither components nor DB resources.
 */
export async function updateWorkspacePackage(
  projectRoot: string,
  packagePath: string,
): Promise<void> {
  await appendWorkspacePackage(
    path.join(projectRoot, 'pnpm-workspace.yaml'),
    packagePath,
  );
}

/**
 * Append a workspace package path to `pnpm-workspace.yaml` if not already present.
 * No-op for Go components (they are not pnpm packages).
 */
export async function updateWorkspace(
  projectRoot: string,
  component: Component,
): Promise<void> {
  if (component.type === 'go') return;
  await appendWorkspacePackage(
    path.join(projectRoot, 'pnpm-workspace.yaml'),
    component.path,
  );
}

/**
 * Append a DB resource path to `pnpm-workspace.yaml` if not already present.
 * Both D1 and postgres DB resources join the workspace — postgres needs
 * workspace membership so its Dockerfile can resolve `catalog:` deps and
 * use `pnpm install --filter @postgres/<name>`.
 */
export async function updateWorkspaceForDatabase(
  projectRoot: string,
  db: DatabaseResource,
): Promise<void> {
  await appendWorkspacePackage(
    path.join(projectRoot, 'pnpm-workspace.yaml'),
    db.path,
  );
}
