import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { Component } from '../engine/template.js';
import { SPEC_FILENAME } from './find.js';
import type { ProjectManifest } from './read.js';

/**
 * Write the spec to `<projectRoot>/.gco.spec.json`.
 */
export async function writeManifest(
  projectRoot: string,
  manifest: ProjectManifest,
): Promise<void> {
  const specPath = path.join(projectRoot, SPEC_FILENAME);

  const spec = {
    version: manifest.spec.version,
    org: manifest.spec.org,
    domain: manifest.spec.domain,
    components: manifest.spec.components,
  };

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
