import { existsSync } from 'node:fs';
import path from 'node:path';
import { findProjectRoot } from './manifest/find.js';
import { readManifest } from './manifest/read.js';
import { appendComponent } from './manifest/write.js';
import { scaffoldComponent } from './scaffold/component.js';
import { updateWorkspace } from './scaffold/project-files/workspace.js';
import { updateCompose } from './scaffold/project-files/compose.js';
import {
  updateReleasePlease,
  updateReleasePleaseManifest,
} from './scaffold/project-files/release-please.js';
import { updateLefthook } from './scaffold/project-files/lefthook.js';
import { renderWorkflows } from './scaffold/project-files/workflows.js';
import type { Component, TemplateContext } from './engine/template.js';

export type ComponentType = Component['type'];

/**
 * Resolve the filesystem path for a component given its type and name.
 *
 * | Type     | Name          | Path                          |
 * |----------|---------------|-------------------------------|
 * | frontend | main          | frontend/main                 |
 * | worker   | notifications | cloudflare/workers/notifications |
 * | backend  | payments      | backend/payments              |
 * | d1       | analytics     | cloudflare/d1/analytics       |
 */
export function resolveComponentPath(type: ComponentType, name: string): string {
  switch (type) {
    case 'frontend':
      return `frontend/${name}`;
    case 'worker':
      return `cloudflare/workers/${name}`;
    case 'backend':
      return `backend/${name}`;
    case 'd1':
      return `cloudflare/d1/${name}`;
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
 * Orchestrate the full `add` flow:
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

  const component: Component = { type, name, path: componentPath };

  // Build template context
  const allComponentsAfterAdd = [...manifest.spec.components, component];

  const context: TemplateContext = {
    projectName: manifest.name,
    org: manifest.spec.org,
    orgRepo: `${manifest.spec.org}/${manifest.name}`,
    domain: manifest.spec.domain,
    componentName: name,
    componentPath,
    components: allComponentsAfterAdd,
    hasComponentType: {
      frontend: allComponentsAfterAdd.some((c) => c.type === 'frontend'),
      worker: allComponentsAfterAdd.some((c) => c.type === 'worker'),
      backend: allComponentsAfterAdd.some((c) => c.type === 'backend'),
      d1: allComponentsAfterAdd.some((c) => c.type === 'd1'),
    },
  };

  // 5. Scaffold component directory
  const { componentFiles } = await scaffoldComponent(
    projectRoot,
    component,
    context,
  );

  // 6. Update config files
  await updateWorkspace(projectRoot, component);
  await updateCompose(projectRoot, component, allComponentsAfterAdd);
  await updateReleasePlease(projectRoot, component);
  await updateReleasePleaseManifest(projectRoot, component);
  await updateLefthook(projectRoot, component);

  const workflowFiles = options.skipWorkflowRender
    ? []
    : await renderWorkflows(projectRoot, context, {
        includeE2e: existsSync(path.join(projectRoot, 'e2e')),
      });

  // 7. Append component to manifest
  await appendComponent(projectRoot, manifest, component);

  return {
    projectRoot,
    component,
    scaffoldedFiles: componentFiles,
    workflowFiles,
  };
}
