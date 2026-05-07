import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { Component } from '../engine/template.js';
import type { ProjectManifest } from './read.js';

/**
 * Write the updated manifest back to `<projectRoot>/package.json`,
 * preserving all non-scaffold fields.
 */
export async function writeManifest(
  projectRoot: string,
  manifest: ProjectManifest,
): Promise<void> {
  const pkgPath = path.join(projectRoot, 'package.json');

  const updated: Record<string, unknown> = {
    ...manifest.raw,
    'gco-scaffold': {
      version: manifest.gcoScaffold.version,
      org: manifest.gcoScaffold.org,
      domain: manifest.gcoScaffold.domain,
      components: manifest.gcoScaffold.components,
    },
  };

  await writeFile(pkgPath, JSON.stringify(updated, null, 2) + '\n', 'utf-8');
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
    gcoScaffold: {
      ...manifest.gcoScaffold,
      components: [...manifest.gcoScaffold.components, component],
    },
  };

  await writeManifest(projectRoot, updated);
  return updated;
}
