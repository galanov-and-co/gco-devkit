import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { existsSync } from 'node:fs';
import * as yaml from 'yaml';
import type { Component } from '../../engine/template.js';

/**
 * Return the workspace package path to add for the given component, or null if none.
 *
 * Go components are not pnpm packages.
 */
function workspacePackageFor(component: Component): string | null {
  return component.type === 'go' ? null : component.path;
}

/**
 * Append a workspace package path to `pnpm-workspace.yaml` if not already present.
 * No-op for backend components.
 */
export async function updateWorkspace(
  projectRoot: string,
  component: Component,
): Promise<void> {
  const workspacePackage = workspacePackageFor(component);
  if (workspacePackage === null) return;

  const wsPath = path.join(projectRoot, 'pnpm-workspace.yaml');

  let doc: yaml.Document;

  if (existsSync(wsPath)) {
    const content = await readFile(wsPath, 'utf-8');
    doc = yaml.parseDocument(content);
  } else {
    doc = yaml.parseDocument('packages: []\n');
  }

  // Ensure `packages` key is a sequence
  let packages = doc.get('packages');
  if (!packages || !(packages instanceof yaml.YAMLSeq)) {
    doc.set('packages', new yaml.YAMLSeq());
    packages = doc.get('packages');
  }

  const packageSeq = packages as yaml.YAMLSeq;

  // Check for duplicates
  const existing = packageSeq.items.map((item) =>
    item instanceof yaml.Scalar ? String(item.value) : String(item),
  );

  if (!existing.includes(workspacePackage)) {
    packageSeq.add(new yaml.Scalar(workspacePackage));
  }

  await writeFile(wsPath, doc.toString(), 'utf-8');
}
