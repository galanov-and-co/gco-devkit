import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { existsSync } from 'node:fs';
import * as yaml from 'yaml';
import type { Component } from '../../engine/template.js';

/**
 * Return the workspace glob to add for the given component type, or null if none.
 *
 * | Type     | Workspace glob          |
 * |----------|-------------------------|
 * | frontend | frontend/*              |
 * | worker   | cloudflare/workers/*    |
 * | d1       | cloudflare/d1/*         |
 * | backend  | (none — Go, not Node)   |
 */
function workspaceGlobFor(component: Component): string | null {
  switch (component.type) {
    case 'frontend':
      return 'frontend/*';
    case 'worker':
      return 'cloudflare/workers/*';
    case 'd1':
      return 'cloudflare/d1/*';
    case 'backend':
      return null;
  }
}

/**
 * Append a workspace glob to `pnpm-workspace.yaml` if not already present.
 * No-op for backend components.
 */
export async function updateWorkspace(
  projectRoot: string,
  component: Component,
): Promise<void> {
  const glob = workspaceGlobFor(component);
  if (glob === null) return;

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

  if (!existing.includes(glob)) {
    packageSeq.add(new yaml.Scalar(glob));
  }

  await writeFile(wsPath, doc.toString(), 'utf-8');
}
