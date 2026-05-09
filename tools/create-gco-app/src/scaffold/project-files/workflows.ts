import { readdir, mkdir, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderTemplate } from '../../engine/template.js';
import type { Component, TemplateContext } from '../../engine/template.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const _candidateDeep = path.resolve(__dirname, '../../../templates');
const TEMPLATES_DIR = existsSync(_candidateDeep)
  ? _candidateDeep
  : path.resolve(__dirname, '../../templates');

type WorkflowType = Exclude<Component['type'], 'd1'>;

const COMPONENT_WORKFLOW_TYPES: WorkflowType[] = [
  'frontend',
  'worker',
  'backend',
];

async function collectFiles(dir: string): Promise<string[]> {
  const results: string[] = [];

  async function walk(current: string, rel: string): Promise<void> {
    let entries;
    try {
      entries = await readdir(current, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      const entryRel = rel ? `${rel}/${entry.name}` : entry.name;
      const entryAbs = path.join(current, entry.name);

      if (entry.isDirectory()) {
        await walk(entryAbs, entryRel);
      } else {
        results.push(entryRel);
      }
    }
  }

  await walk(dir, '');
  return results.sort();
}

function stripEtaExtension(filePath: string): string {
  return filePath.endsWith('.eta') ? filePath.slice(0, -4) : filePath;
}

function hasComponent(
  components: Component[],
  type: Component['type'],
): boolean {
  return components.some((component) => component.type === type);
}

function shouldRenderCommonWorkflow(
  fileName: string,
  components: Component[],
  includeE2e: boolean,
): boolean {
  if (fileName === 'e2e-ci.yml.eta') return includeE2e;
  if (fileName === 'openapi-ci.yml.eta') {
    return hasComponent(components, 'backend') || hasComponent(components, 'worker');
  }
  return true;
}

function componentWorkflowFileName(
  component: Component,
  templateRelPath: string,
): string {
  const baseName = stripEtaExtension(path.basename(templateRelPath));
  return `${component.type}-${component.name}-${baseName}`;
}

function typeWorkflowFileName(
  type: WorkflowType,
  templateRelPath: string,
): string {
  const baseName = stripEtaExtension(path.basename(templateRelPath));
  return `${type}-${baseName}`;
}

function buildWorkflowContext(
  context: TemplateContext,
  components: Component[],
  includeE2e: boolean,
): TemplateContext {
  return {
    ...context,
    components,
    hasComponentType: {
      ...context.hasComponentType,
      frontend: hasComponent(components, 'frontend'),
      worker: hasComponent(components, 'worker'),
      backend: hasComponent(components, 'backend'),
      d1: hasComponent(components, 'd1'),
      e2e: includeE2e,
    },
  };
}

export interface RenderWorkflowOptions {
  includeE2e: boolean;
}

/**
 * Render GitHub workflow templates from `templates/.github/workflows/` into
 * `<projectRoot>/.github/workflows/`.
 *
 * Layout conventions:
 * - `common/` renders once, with small feature gates for e2e/openapi.
 * - `{frontend,worker,backend}/ci-like.yml.eta` renders once per component.
 * - `{worker,backend}/deploy.yml.eta` renders once per component type.
 */
export async function renderWorkflows(
  projectRoot: string,
  context: TemplateContext,
  options: RenderWorkflowOptions,
): Promise<string[]> {
  const components = context.components ?? [];
  const workflowContext = buildWorkflowContext(
    context,
    components,
    options.includeE2e,
  );
  const workflowsTemplateDir = path.join(TEMPLATES_DIR, '.github', 'workflows');
  const workflowsDestDir = path.join(projectRoot, '.github', 'workflows');

  await mkdir(workflowsDestDir, { recursive: true });

  const written: string[] = [];

  const commonDir = path.join(workflowsTemplateDir, 'common');
  for (const relPath of await collectFiles(commonDir)) {
    if (!shouldRenderCommonWorkflow(relPath, components, options.includeE2e)) {
      continue;
    }

    const srcPath = path.join(commonDir, relPath);
    const destRelPath = stripEtaExtension(relPath);
    const destPath = path.join(workflowsDestDir, destRelPath);
    const rendered = await renderTemplate(srcPath, {
      ...workflowContext,
      workflowFileName: destRelPath,
    });

    await mkdir(path.dirname(destPath), { recursive: true });
    await writeFile(destPath, rendered, 'utf-8');
    written.push(path.join('.github', 'workflows', destRelPath));
  }

  for (const type of COMPONENT_WORKFLOW_TYPES) {
    const typeComponents = components.filter((component) => component.type === type);
    if (typeComponents.length === 0) continue;

    const typeDir = path.join(workflowsTemplateDir, type);
    for (const relPath of await collectFiles(typeDir)) {
      if (relPath === 'deploy.yml.eta') {
        const destRelPath = typeWorkflowFileName(type, relPath);
        const srcPath = path.join(typeDir, relPath);
        const destPath = path.join(workflowsDestDir, destRelPath);
        const rendered = await renderTemplate(srcPath, {
          ...workflowContext,
          workflowFileName: destRelPath,
        });

        await mkdir(path.dirname(destPath), { recursive: true });
        await writeFile(destPath, rendered, 'utf-8');
        written.push(path.join('.github', 'workflows', destRelPath));
        continue;
      }

      for (const component of typeComponents) {
        const destRelPath = componentWorkflowFileName(component, relPath);
        const srcPath = path.join(typeDir, relPath);
        const destPath = path.join(workflowsDestDir, destRelPath);
        const rendered = await renderTemplate(srcPath, {
          ...workflowContext,
          componentName: component.name,
          componentPath: component.path,
          workflowFileName: destRelPath,
        });

        await mkdir(path.dirname(destPath), { recursive: true });
        await writeFile(destPath, rendered, 'utf-8');
        written.push(path.join('.github', 'workflows', destRelPath));
      }
    }
  }

  return written;
}
