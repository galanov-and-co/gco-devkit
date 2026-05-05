import { findProjectRoot } from './manifest/find.js';
import { readManifest } from './manifest/read.js';
import { appendComponent } from './manifest/write.js';
import { scaffoldComponent } from './scaffold/component.js';
import { updateWorkspace } from './updaters/workspace.js';
import { updateCompose } from './updaters/compose.js';
import { updateReleasePlease, updateReleasePleaseManifest } from './updaters/release-please.js';
import { updateDependabot } from './updaters/dependabot.js';
import { updateLefthook } from './updaters/lefthook.js';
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
 * 6. Update config files (workspace, compose, release-please, dependabot, lefthook)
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
  const duplicate = manifest.gcoScaffold.components.find(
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
  const allComponentsAfterAdd = [...manifest.gcoScaffold.components, component];

  const context: TemplateContext = {
    projectName: manifest.name,
    org: manifest.gcoScaffold.org,
    orgRepo: `${manifest.gcoScaffold.org}/${manifest.name}`,
    domain: manifest.gcoScaffold.domain,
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
  const { componentFiles, workflowFiles } = await scaffoldComponent(
    projectRoot,
    component,
    context,
  );

  // 6. Update config files
  await updateWorkspace(projectRoot, component);
  await updateCompose(projectRoot, component, allComponentsAfterAdd);
  // CI workflows are already written by scaffoldComponent (from github-workflows/ dir)
  await updateReleasePlease(projectRoot, component);
  await updateReleasePleaseManifest(projectRoot, component);
  await updateDependabot(projectRoot, component);
  await updateLefthook(projectRoot, component);

  // 7. Append component to manifest
  await appendComponent(projectRoot, manifest, component);

  return {
    projectRoot,
    component,
    scaffoldedFiles: componentFiles,
    workflowFiles,
  };
}
